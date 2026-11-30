"""Bind the primary school course materials to the local originals and exam index."""

import argparse
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
import unicodedata

import fitz


ROOT = Path(__file__).resolve().parents[2]
CURRICULUM = ROOT / "resources/curriculum"
SUBJECTS = {"chinese": "语文", "math": "数学", "english": "英语"}
GRADES = "一二三四五六"
TERMS = {"upper": "上", "lower": "下"}


def load_json(file):
    return json.loads(file.read_text(encoding="utf-8"))


def normalized(text):
    return "".join(c.lower() for c in unicodedata.normalize("NFKC", text) if c.isalnum())


def select_book(manifests, subject, grade, term):
    def edition(book):
        if subject == "english":
            series = "人教版（PEP）（三年级起点）" if grade >= 3 else "人教版（一年级起点）"
            return book["edition"].startswith(series)
        return book["edition"] == {"math": "人教版", "chinese": "统编版"}[subject]

    matches = [
        book for book in manifests[subject] if book["grade"] == grade
        and book["term"] == term and edition(book)
    ]
    if len(matches) != 1:
        raise ValueError(f"教材身份数量不符 {subject} {grade} {term}: {len(matches)}")
    return matches[0]


def plans(subject):
    path = CURRICULUM / "primary-library" / f"{subject}.txt"
    current = None
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        if line.startswith("@"):
            if current is not None:
                yield current
            grade, term, last = line[1:].split()
            current = {"grade": int(grade), "term": term, "lastPrintPage": int(last), "units": []}
        else:
            fields = line.split("|")
            unit = {"title": fields[1], "start": int(fields[0])}
            if subject == "chinese":
                unit["entries"] = [entry.rsplit("@", 1) for entry in fields[7].split("~")]
            current["units"].append(unit)
    if current is not None:
        yield current


def page_fingerprint(page):
    return sha256(page.get_text(sort=True).encode()).hexdigest()


def toc_spans(subject, grade, term):
    if subject == "chinese":
        return (4, 6 if grade == 1 else 5)
    if subject == "math":
        return (5, 6)
    directory = 6 if grade < 3 and term == "upper" else 5
    return (directory, directory)


def is_toc_title(name, directory, combined):
    key = normalized(name)
    if key in combined:
        return True
    # Some publisher headings split off ordinal digits or have punctuation in a different column.
    shortened = key.removeprefix("1") if key.startswith("1") else key
    return shortened in directory


def check_book(subject, book, plan, root):
    path = (root / book["repositoryPath"]).resolve(strict=True)
    if not path.is_relative_to(root):
        raise ValueError(f"教材不在指定原件目录内: {book['id']}")
    fingerprint = sha256(path.read_bytes()).hexdigest()
    if path.stat().st_size != book["bytes"] or fingerprint != book["sha256"]:
        raise ValueError(f"教材原件与清单不符: {book['id']}")
    grade, term = plan["grade"], plan["term"]
    scanned = subject == "english" and grade < 3 and term == "lower"
    offset = 4 if scanned else 5
    start_toc, end_toc = toc_spans(subject, grade, term)
    with fitz.open(path) as pdf:
        if len(pdf) != book["pages"]:
            raise ValueError(f"教材页数不符: {book['id']}")
        version_match = re.search(r"((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月\s*第\s*(\d+)\s*版", pdf[2].get_text())
        publication = f"{version_match[1]}年{version_match[2]}月第{version_match[3]}版" if version_match else None
        contents = [pdf[n - 1] for n in range(start_toc, end_toc + 1)]
        directory = normalized("\n".join(page.get_text() for page in contents))
        sorted_directory = normalized("\n".join(page.get_text(sort=True) for page in contents))
        units = []
        for index, unit in enumerate(plan["units"]):
            marker = unit["title"]
            print_start = unit["start"]
            print_end = plan["units"][index + 1]["start"] - 1 if index < len(plan["units"]) - 1 else plan["lastPrintPage"]
            if scanned and index == 0:
                # Grade 1/2 lower have image-only content and printed page 2 appears at physical page 6.
                assert print_start == 2 and start_toc == 5 and offset == 4
            if not (1 <= print_start <= print_end <= len(pdf) - offset):
                raise ValueError(f"超出教材页段: {book['id']} {marker} {print_start}-{print_end}")
            pages = [print_start + offset, print_end + offset]
            first = pdf[pages[0] - 1]
            if not scanned and not first.get_text().strip():
                raise ValueError(f"首教学页为空: {book['id']} {marker} {pages[0]}")
            labels = [title for title, _ in unit["entries"]] if subject == "chinese" else [marker]
            direct_match = all(is_toc_title(name, directory, sorted_directory) for name in labels) if not scanned else None
            if direct_match is False:
                raise ValueError(f"目录未定位到课题: {book['id']} {labels}")
            boundary = {
                "printPages": [print_start, print_end], "pdfPages": pages,
                "directoryProof": "visual" if scanned else "text",
                "directoryEntryCount": len(labels),
                "firstPageTextSha256": None if scanned else page_fingerprint(first),
            }
            if subject == "chinese":
                for title, print_page in unit["entries"]:
                    if not print_start <= int(print_page) <= print_end:
                        raise ValueError(f"课文页超出单元: {book['id']} {title}@{print_page}")
            units.append(boundary)
        return {
            "subject": subject, "grade": grade, "term": term, "sourceBookId": book["id"],
            "pdfSha256": fingerprint, "pdfPages": len(pdf), "publisher": "人民教育出版社",
            "series": book["edition"], "publication": publication,
            "directoryPdfPages": [start_toc, end_toc], "scannedDirectory": scanned, "units": units,
        }


def paper_refs(index, subject, grade, term, units):
    school_grade = GRADES[grade - 1]
    term_char = TERMS[term]
    other = "下" if term == "upper" else "上"
    rows = index.execute(
        """select id,title,detail_sha256,expected from papers
           where subject=? and grade=? and content_state='complete' and available>=3
           order by year desc, available desc, id""",
        (SUBJECTS[subject], school_grade + "年级"),
    ).fetchall()
    candidates = []
    for paper in rows:
        title = paper[1]
        if re.search(r"苏教|北师|西师|沪教|青岛版|外研|湘少|冀教|译林|教科版|精通", title):
            continue
        if re.search(f"(?:{school_grade}年级|{grade}年级)\\s*[（(]?{other}|{school_grade}{other}(?:学期|册|语文|数学|英语|\\s)", title):
            continue
        exact = bool(re.search(f"(?:{school_grade}年级|{grade}年级)\\s*[（(]?{term_char}|{school_grade}{term_char}", title))
        candidates.append((normalized(title), exact, paper))

    def anchors(unit):
        if subject == "chinese":
            return [normalized(title) for title, _ in unit["entries"]
                    if len(normalized(title)) >= 4 and not re.search("语文园地|快乐读书|读书吧", title)]
        if subject == "english":
            name = re.sub(r"^Unit \d+\s+", "", unit["title"])
            return [] if name.startswith(("Revision", "Recycle")) or len(normalized(name)) < 7 else [normalized(name)]
        name = re.sub(r"^数学广角[—-]+", "", unit["title"])
        return [] if name in {"准备课", "总复习", "位置", "比", "圆", "整理和复习"} else [normalized(name)]

    for unit in units:
        keys = anchors(unit)
        matches = [(exact, row) for title, exact, row in candidates if any(key in title for key in keys)]
        match = next((row for exact, row in matches if exact), matches[0][1] if matches else None)
        if match is None:
            yield None
            continue
        paper_id, paper_title, paper_sha, count = match
        sample = index.execute(
            """select i.position,i.question_key,q.sha256 from paper_items i
               join questions q on q.id=i.question_key
               where i.paper_id=? and i.available=1 and q.has_answer=1 order by i.position limit 1""",
            (paper_id,),
        ).fetchone()
        yield {
            "paperId": paper_id, "title": paper_title, "detailSha256": paper_sha,
            "indexedQuestions": count, "referenceLevel": "titleCandidate",
            **({"indexSamplePosition": sample[0], "indexSampleQuestionId": sample[1], "questionSha256": sample[2]} if sample else {}),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--textbook-root", required=True, type=Path)
    parser.add_argument("--catalog", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    original_root = args.textbook_root.resolve(strict=True)
    primary = load_json(CURRICULUM / "chinatextbook-primary-v1.json")["books"]
    manifests = {"chinese": load_json(CURRICULUM / "chinatextbook-chinese-v1.json")["books"]}
    manifests.update({s: [b for b in primary if b["subject"] == s] for s in ("math", "english")})
    books = []
    digest = {}
    with closing(sqlite3.connect(args.catalog.resolve(strict=True).as_uri() + "?mode=ro", uri=True)) as index:
        index.execute("PRAGMA query_only=ON")
        for subject in SUBJECTS:
            source = CURRICULUM / "primary-library" / f"{subject}.txt"
            digest[subject] = sha256(source.read_text(encoding="utf-8").encode()).hexdigest()
            for plan in plans(subject):
                grade, term = plan["grade"], plan["term"]
                book = select_book(manifests, subject, grade, term)
                info = check_book(subject, book, plan, original_root)
                for unit, ref in zip(info["units"], paper_refs(index, subject, grade, term, plan["units"]), strict=True):
                    if ref is not None:
                        unit["examReference"] = ref
                books.append(info)
                print(f"{subject} {grade} {term}: {len(info['units'])} units")
    assert len(books) == 36 and len({(b["subject"], b["grade"], b["term"]) for b in books}) == 36
    with args.out.open("w", encoding="utf-8", newline="\n") as stream:
        json.dump({"format": "primary-library-textbook-proof-v1", "planSha256": digest, "books": books}, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    print("books", len(books), "units", sum(len(b["units"]) for b in books),
          "titleCandidates", sum("examReference" in u for b in books for u in b["units"]))


if __name__ == "__main__":
    main()
