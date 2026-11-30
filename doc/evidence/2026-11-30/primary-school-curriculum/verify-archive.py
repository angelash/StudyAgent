"""Replay the archived curriculum draft checks from a checkout with local source assets."""

import argparse
from collections import Counter
from contextlib import closing
import gzip
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import unicodedata


ROOT = Path(__file__).resolve().parents[4]
DESIGN = ROOT / "doc/product/primary-school"
ASSETS = ROOT / "data/assets"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def read_only(path):
    connection = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA query_only=ON")
    return closing(connection)


def verify_textbook(plan, textbook_root):
    sources = read_json(ROOT / "resources/curriculum/chinatextbook-primary-v1.json")
    textbook = plan["textbook"]
    source = next(row for row in sources["books"] if row["id"] == textbook["sourceBookId"])
    original = textbook_root / source["repositoryPath"]
    extracted = ROOT / source["extractedPath"]
    assert digest(original) == source["sha256"] == textbook["sha256"], "textbook changed"
    assert original.stat().st_size == source["bytes"]
    assert digest(extracted) == source["extractedSha256"], "page extraction changed"
    pages = read_json(extracted)["pages"]
    assert [page["page"] for page in pages] == list(range(1, textbook["pages"] + 1))

    draft = (DESIGN / "grade4-math-pilot.md").read_text(encoding="utf-8")
    lessons = {}
    visited_print_pages = []
    for course in plan["courses"]:
        for lesson in course["lessons"]:
            lesson_id = lesson["id"]
            start, end = lesson["printPages"]
            assert lesson_id not in lessons and lesson_id.startswith(course["unit"] + "-")
            assert lesson["pdfPages"] == [start + 5, end + 5], lesson_id
            displayed = str(start) if start == end else f"{start}–{end}"
            assert re.search(rf"^\| {lesson_id} [^|]+\| {displayed} \|", draft, re.M), lesson_id
            assert all(page["text"].strip() for page in pages[start + 4 : end + 5]), lesson_id
            visited_print_pages.extend(range(start, end + 1))
            lessons[lesson_id] = lesson
    assert visited_print_pages == list(range(2, 47)), "incomplete or overlapping source pages"
    return lessons


def verify_papers(plan, lessons):
    papers = {}
    sample = None
    statuses = Counter()
    coverage = set()
    images = 0
    seen_links = set()
    with read_only(ASSETS / "catalog.sqlite3") as index, read_only(ASSETS / "shijuanbao/archive.sqlite3") as archive:
        for paper in plan["papers"]:
            paper_id = paper["id"]
            detail, = archive.execute("SELECT detail FROM papers WHERE key=?", (paper_id,)).fetchone()
            row = index.execute("SELECT * FROM papers WHERE id=?", (paper_id,)).fetchone()
            assert row["title"] == paper["title"] and row["grade"] == "四年级" and row["subject"] == "数学"
            assert row["content_state"] == paper["structureStatus"]
            assert (row["expected"], row["available"]) == (paper["indexedItemCount"], paper["indexedAvailableCount"])
            assert hashlib.sha256(detail.encode()).hexdigest() == row["detail_sha256"] == paper["archiveDetailSha256"]
            payload = json.loads(detail)
            assert paper_id not in papers
            papers[paper_id] = payload["struct_html"], {str(q["uuid"]): q for q in payload["questions"]}

        for link in plan["links"]:
            key = link["paperId"], link["paperItemPosition"]
            assert key not in seen_links and link["lessonId"] in lessons and link["reason"].strip()
            seen_links.add(key)
            layout, questions = papers[key[0]]
            item = index.execute(
                """SELECT p.source_uuid, p.question_key, p.available, q.sha256, q.has_answer
                   FROM paper_items AS p LEFT JOIN questions AS q ON p.question_key=q.id
                   WHERE p.paper_id=? AND p.position=?""",
                key,
            ).fetchone()
            assert item["source_uuid"] in layout and item["question_key"] == link["questionId"]
            assert item["sha256"] == link["indexQuestionSha256"]
            assert bool(item["available"]) == link["questionAvailableInIndex"]
            question = questions.get(item["source_uuid"], {})
            assert question.get("display_order") == link["originalLabel"]
            media_digests = []
            for url in re.findall(r"""<img[^>]+src=['"]([^'"]+)""", question.get("title") or "", re.I):
                media = archive.execute("SELECT * FROM media_jobs WHERE url=?", (url,)).fetchone()
                path = (ASSETS / "shijuanbao" / media["path"]).resolve()
                assert path.is_relative_to(ASSETS / "shijuanbao/media") and media["state"] == "done"
                assert path.stat().st_size == media["bytes"] and digest(path) == media["sha256"]
                media_digests.append(media["sha256"])
            assert media_digests == link["imageSha256"]
            images += len(media_digests)
            status = link["status"]
            assert status in {"practiceCandidate", "review", "excluded"}
            statuses[status] += 1
            if status == "practiceCandidate":
                assert item["available"] and item["has_answer"] and question.get("answer")
                coverage.add(link["lessonId"])
            if key == ("2:I-57634ACFC888444A8236", 4):
                sample = link["lessonId"], question["answer"]
    return statuses, coverage, images, sample


def verify_sample(lessons, sample):
    lesson_id, answer = sample
    expected = tuple(part.strip() for part in unicodedata.normalize("NFKC", answer).split(","))
    assert expected == ("6", "十万"), "paper answer changed"
    assert lessons[lesson_id]["printPages"] == [2, 4]

    position, unit = expected
    for response, correct in (
        (("6", "十万"), True),
        (("六", "十万"), True),
        (("5", "万"), False),
        (("6", "十万位"), False),
    ):
        normalized_position = unicodedata.normalize("NFKC", response[0])
        normalized_position = {"六": "6"}.get(normalized_position, normalized_position)
        is_correct = normalized_position == position and response[1] == unit
        assert is_correct == correct, response
    assert lesson_id == "U1-01", "incorrect response must return to the place-value lesson"
    assert all((number + 5000) // 10000 == expected for number, expected in ((384999, 38), (385000, 39), (385001, 39)))
    assert 1650004 != 165 * 10000 and (1650004 + 5000) // 10000 == 165
    return {"paperLesson": lesson_id, "paperAnswerCases": 4, "roundingBoundaryCases": 3, "exactVsApproximateCases": 1}


def verify_semesters():
    design = (DESIGN / "grade-and-subject-map.md").read_text(encoding="utf-8")
    sems = [grade + term for grade in "一二三四五六" for term in "上下"]
    sections = re.findall(r"^## [^\n]+\n(.*?)(?=^## |\Z)", design, re.M | re.S)[:3]
    planned = 0
    for section, width in zip(sections, (3, 3, 5), strict=True):
        rows = [line.strip("|").split("|") for line in re.findall(r"^\| [一二三四五六][上下] \|.*$", section, re.M)]
        assert [cols[0].strip() for cols in rows] == sems
        for cols in rows:
            assert len(cols) == width + 1 and all(cell.strip() for cell in cols[1:])
            optional_elective = width == 3 and cols[0].strip()[0] in "一二"
            assert ("校本" in cols[-1]) == optional_elective
            planned += width - int(optional_elective)
    assert planned == 124
    return {"terms": len(sems), "nationalSubjectTerms": planned - len(sems), "plannedArtsStrands": 2}


def verify_frozen_content():
    path = ROOT / "doc/evidence/2026-11-03/content-paused-business-closure/content-freeze.json.gz"
    with gzip.open(path, "rt", encoding="utf-8") as stream:
        items = json.load(stream)["files"]
    for item in items:
        file = ROOT / item["path"]
        assert file.stat().st_size == item["bytes"] and digest(file) == item["sha256"], item["path"]
    return len(items)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--textbook-root", type=Path, required=True)
    args = parser.parse_args()
    plan = read_json(DESIGN / "grade4-math-paper-links.json")
    assert plan["formalMeasurementEligible"] is False
    lessons = verify_textbook(plan, args.textbook_root.resolve())
    statuses, coverage, images, sample = verify_papers(plan, lessons)
    validation = {
        "pilotCourses": len(plan["courses"]),
        "pilotLessons": len(lessons),
        "paperSources": len(plan["papers"]),
        "paperLinkDecisions": dict(statuses),
        "imageReadbacks": images,
        "lessonsWithPaperPractice": len(coverage),
        "lessonsWithOriginalPracticeOnly": sorted(lessons.keys() - coverage),
        "offlineAnswerWalkthrough": verify_sample(lessons, sample),
        "curriculumPlan": verify_semesters(),
        "unchangedFrozenContentFiles": verify_frozen_content(),
    }
    print(json.dumps(validation, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
