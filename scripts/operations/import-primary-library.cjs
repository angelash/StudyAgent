#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
require('reflect-metadata');

const root = path.resolve(__dirname, '../..');
const dist = path.join(root, 'apps/api/dist/apps/api/src');
const fromApi = name => require(path.join(dist, name + '.js'));
const { InMemoryStoreService } = fromApi('infrastructure/in-memory-store.service');
const { StudentsService } = fromApi('modules/students/students.service');
const { SourceCourseService } = fromApi('modules/learning/source-course.service');
const { sourceDigest, checkGeneratedCourse } = fromApi('modules/learning/source-course-content');
const { readCourseSelection } = fromApi('modules/learning/source-course-selection');
const assets = path.join(root, 'resources/curriculum/primary-library');
const subjectNames = { chinese: '语文', math: '数学', english: '英语' };
const gradeNames = ['一', '二', '三', '四', '五', '六'];
const importKind = 'import-primary-library-v1';
const pilot = require(path.join(root, 'doc/product/primary-school/grade4-math-paper-links.json'));

function readPlans(subject, expected) {
  const text = fs.readFileSync(path.join(assets, subject + '.txt'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(createHash('sha256').update(text).digest('hex'), expected, `${subject} 讲练稿与来源核查不一致`);
  const plans = new Map();
  let current;
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('@')) {
      const [grade, term, printedEnd] = line.slice(1).split(' ');
      const key = `${grade}:${term}`;
      assert(!plans.has(key), `${subject} 同册重复`);
      current = { printedEnd: Number(printedEnd), units: [] };
      plans.set(key, current);
      continue;
    }
    const fields = line.split('|');
    assert.equal(fields.length, subject === 'chinese' ? 8 : 7);
    const [start, title, concept, example, prompt, choices, mistake, entries] = fields;
    const options = choices.split('~');
    assert.equal(new Set(options).size, 4, title);
    const separator = mistake.indexOf('。');
    assert(separator > 0 && separator < mistake.length - 1, title);
    current.units.push({
      start: Number(start), title, concept, example, prompt, options, mistake: mistake.slice(0, separator + 1),
      correction: mistake.slice(separator + 1), entries: entries?.split('~') ?? [],
    });
  }
  assert.equal(plans.size, 12);
  return plans;
}

function buildQuestion(prompt, choices, correctIndex, explanation, hints) {
  const options = [...choices.slice(4 - correctIndex), ...choices.slice(0, 4 - correctIndex)];
  return { prompt, options, answer: correctIndex, explanation, hints };
}

function pilotReferences(book, range) {
  if (book.pdfSha256 !== pilot.textbook.sha256) return [];
  const parts = pilot.courses.flatMap(course => course.lessons)
    .filter(lesson => lesson.printPages[0] >= range[0] && lesson.printPages[1] <= range[1]);
  const paperTitles = new Map(pilot.papers.map(paper => [paper.id, paper.title]));
  return pilot.links.filter(link => link.status === 'practiceCandidate' && parts.some(part => part.id === link.lessonId))
    .map(link => `试点已对照《${paperTitles.get(link.paperId).trim()}》卷内第 ${link.paperItemPosition} 项。${link.reason}`);
}

function prepareLesson(book, row, source, sourceIndex, unitIndex) {
  assert.equal(row.start, source.printPages[0]);
  const range = pages => pages[0] === pages[1] ? `${pages[0]}` : `${pages[0]}–${pages[1]}`;
  const volume = `${gradeNames[book.grade - 1]}年级${book.term === 'upper' ? '上' : '下'}册`;
  const version = book.publication ? `，${book.publication}` : '';
  const locator = `${book.publisher}《${subjectNames[book.subject]}》${book.series} ${volume}${version}。` +
    `印刷第 ${range(source.printPages)} 页，PDF 第 ${range(source.pdfPages)} 页。`;
  const candidate = source.examReference;
  const reference = candidate ? `待审试卷线索《${candidate.title.trim()}》。按教材主题或课文题名匹配。` : '';
  const entries = row.entries.map(entry => {
    const separator = entry.lastIndexOf('@');
    return `第 ${entry.slice(separator + 1)} 页　${entry.slice(0, separator)}`;
  });
  const lesson = {
    title: row.title,
    objective: row.concept,
    introduction: `打开课本的对应页，看看「${row.title}」的第一个情境。先读清条件，再试做下面的示范。`,
    concept: row.concept,
    notes: [row.concept.slice(0, 74), row.correction.slice(0, 74)],
    example: {
      scenario: row.example,
      steps: ['比较原题条件与示范中的写法。', row.correction],
      board: [row.example.slice(0, 74), row.correction.slice(0, 74)],
      conclusion: row.concept.slice(0, 200),
    },
    misconception: { claim: row.mistake, correction: row.correction, board: [row.mistake.slice(0, 74), row.correction.slice(0, 74)] },
    transfer: book.subject === 'english'
      ? '遮住示范，换一个名字、地点、数量或时间，和同伴轮流说一遍。用相同句型核对关键词和意思。'
      : '找出书中同一主题的另一处例子，按本节方法完成。把判断依据或运算步骤讲给同伴，再用书页核对。',
    summary: row.concept,
    takeaways: [row.concept.slice(0, 74), row.correction.slice(0, 74)],
    citations: [{ sourceKey: `src-1-${sourceIndex}`, quote: locator }],
    questions: [
      buildQuestion(row.prompt, row.options, unitIndex % 4,
        `可选「${row.options[0]}」。${row.concept}`, ['先找题目给出的条件或情境。', row.correction]),
      buildQuestion(`有同学作答时遇到这类问题。${row.mistake}怎样复查最合适？`,
        [row.correction, '只看哪个选项用的字最多。', '沿用第一次的想法，不再回看题目条件。', '换成另一题的结论，直接抄在这里。'],
        (unitIndex + 2) % 4, row.correction, ['回到本节的示范。', '找能针对错因调整的做法。']),
    ],
  };
  const section = [locator, row.title, row.concept, ...entries, ...pilotReferences(book, source.printPages), reference]
    .filter(Boolean).join('\n');
  return { lesson, section };
}

function prepareLibrary(subjects) {
  const proof = require(path.join(assets, 'sources.json'));
  assert.equal(proof.format, 'primary-library-textbook-proof-v1');
  const plan = Object.fromEntries(subjects.map(subject => [subject, readPlans(subject, proof.planSha256[subject])]));
  return proof.books.filter(book => subjects.includes(book.subject)).flatMap(book => {
    const { subject, grade, term } = book;
    const bookKey = `${subject}:${grade}:${term}`;
    const spec = plan[subject].get(`${grade}:${term}`);
    assert.equal(book.units.length, spec.units.length, bookKey);
    assert.equal(book.units.at(-1).printPages[1], spec.printedEnd, bookKey);
    const volume = `${gradeNames[grade - 1]}年级${subjectNames[subject]}${term === 'upper' ? '上' : '下'}册`;
    const elective = subject === 'english' && grade < 3;
    const parts = Math.ceil(book.units.length / 6);
    const partSize = Math.ceil(book.units.length / parts);
    return Array.from({ length: parts }, (_, index) => {
      const start = index * partSize;
      const selected = book.units.slice(start, start + partSize);
      const entries = selected.map((source, local) => prepareLesson(book, spec.units[start + local], source, local + 1, start + local));
      const title = volume + (elective ? '（选修）' : '') + (parts === 1 ? '' : ` · 第${index + 1}篇`);
      const role = `${gradeNames[grade - 1]}年级${subjectNames[subject]}`;
      const goal = `按 ${book.series} ${volume}，学习${entries.map(x => x.lesson.title).join('、')}。`;
      const overview = `${book.series} ${volume}${elective ? '听说选修。' : '。'}` +
        `包含 ${entries.length} 节单元微课，每节有讲解、例子、易错点与随堂练习。`;
      const requestKey = `primary-library-v1:${bookKey}:${index + 1}`;
      const result = { title, overview, lessons: entries.map(x => x.lesson) };
      const sections = entries.map(x => x.section);
      return { bookKey, subject, grade, term, elective, role, goal, title, requestKey, sections, result, editionSha: book.pdfSha256 };
    });
  });
}

async function importPart(store, students, courses, learner, owner, part, previous) {
  const { subject, title, goal, requestKey, sections, result, editionSha } = part;
  const hash = sourceDigest({ result, sections, editionSha });
  let view;
  if (previous) {
    assert.equal(previous.ownerUserId, owner.id);
    assert.deepEqual(previous.requests.find(request => request.key === requestKey), { key: requestKey, hash, kind: importKind });
    assert.deepEqual(previous.result, checkGeneratedCourse(result, previous.sources));
    view = await courses.get(owner, previous.id);
  } else {
    const material = courses.addText(owner, {
      title: `${title} · 教材页与练习出处`, sections, studentId: learner.id, subject, requestKey: `${requestKey}:text`,
    });
    const selection = readCourseSelection(store, students, owner, {
      title, goal, studentId: learner.id, subject, language: 'zh-CN', minutesPerSession: 15, modelId: 'auto', targetAtomIds: [],
      selections: [{ materialId: material.material.id, version: material.version, pages: sections.map((_, index) => index + 1) }],
    });
    const checked = checkGeneratedCourse(result, selection.sources);
    const fingerprint = sourceDigest({ input: selection.input, sources: selection.sources, result: checked });
    const id = store.nextId('source_course');
    const now = new Date().toISOString();
    store.append('sourceCourses', {
      id, ownerUserId: owner.id, studentId: learner.id, subject, audience: `${part.role}学习者`,
      targetGoals: selection.targetGoals, input: selection.input, sources: selection.sources, revision: 0,
      status: 'ready', taskId: null, result: checked, originalResult: structuredClone(checked), edits: [], fingerprint,
      modelName: null, confirmedAt: null, createdAt: now, updatedAt: now,
      requests: [{ key: requestKey, hash, kind: importKind }],
    });
    view = await courses.confirm(owner, id, { expectedRevision: 0, requestKey: `${requestKey}:confirm`, fingerprint });
  }
  assert.equal(view.status, 'active', title);
  assert.equal(view.sourceStatus, 'current', title);
  assert.equal(view.formalMeasurementEligible, false, title);
  assert(view.lessons.every(lesson => lesson.steps.length === 6 && lesson.questions.length === 2 && lesson.sourceReferences.length === 1));
  return {
    bookKey: part.bookKey, title, id: view.id, subject, grade: part.grade, term: part.term, elective: part.elective,
    reused: Boolean(previous), fingerprint: view.fingerprint, lessons: view.lessonCount, questions: view.lessonCount * 2,
  };
}

async function run(args) {
  assert(path.resolve(process.cwd()) === root, 'Run from the StudyAgent checkout.');
  assert(args['data-dir'] && args.student && !(args.apply && args['read-back']), 'Specify --data-dir and --student with optional --apply or --read-back.');
  const dataDir = fs.realpathSync(args['data-dir']);
  fs.accessSync(path.join(dataDir, 'study-agent.sqlite3'));
  const subjects = args.subject ? [args.subject] : Object.keys(subjectNames);
  assert(subjects.every(subject => Object.hasOwn(subjectNames, subject)), 'Unsupported subject.');
  const parts = prepareLibrary(subjects);
  process.env.NODE_ENV = 'production';
  process.env.STUDY_STORAGE = 'sqlite';
  process.env.STUDY_DATA_DIR = dataDir;
  process.env.STUDY_STORE_STRICT_CONTEXT = 'true';
  const store = new InMemoryStoreService();
  await store.onModuleInit();
  try {
    const students = new StudentsService(store);
    const courses = new SourceCourseService(store, students);
    const transaction = async () => {
      const learner = store.find('students', { id: args.student });
      assert(learner && learner.grade >= 1 && learner.grade <= 6, 'The selected learner is not an elementary profile.');
      const binding = store.select('bindings', { studentId: learner.id, status: 'active', relation: 'guardian' });
      assert.equal(binding.length, 1, 'Expected one active guardian for the selected profile.');
      const owner = store.find('users', { id: binding[0].parentUserId, role: 'parent', status: 'active' });
      assert(owner, 'The bound guardian account is unavailable.');
      students.assertCanAccessStudent(owner, learner.id);
      const existing = store.select('sourceCourses', { studentId: learner.id, subject: subjects });
      const previous = new Map();
      for (const row of existing) {
        const marker = row.requests.find(request => request.kind === importKind);
        if (!marker) continue;
        assert(!previous.has(marker.key), `Duplicate import ${marker.key}`);
        previous.set(marker.key, row);
      }
      const report = [];
      for (const part of parts) {
        const match = previous.get(part.requestKey);
        if (args['read-back']) assert(match, `Missing published course ${part.title}`);
        if (!match) assert(existing.every(row => row.input.title !== part.title), `Existing title ${part.title}`);
        report.push(await importPart(store, students, courses, learner, owner, part, match));
      }
      for (const subject of subjects) {
        const rows = await courses.list(owner, { studentId: learner.id, subject });
        const ids = new Set(rows.filter(row => row.status === 'active').map(row => row.id));
        assert(report.filter(entry => entry.subject === subject).every(entry => ids.has(entry.id)));
      }
      return report;
    };
    const report = args.apply ? await store.transaction(transaction) : await store.requestContext(transaction);
    return { mode: args.apply ? 'apply' : args['read-back'] ? 'read-back' : 'preview', courses: report };
  } finally {
    await store.onModuleDestroy();
  }
}

const { values } = parseArgs({ options: {
  'data-dir': { type: 'string' }, student: { type: 'string' }, subject: { type: 'string' },
  apply: { type: 'boolean' }, 'read-back': { type: 'boolean' },
} });
run(values).then(report => console.log(JSON.stringify(report, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
