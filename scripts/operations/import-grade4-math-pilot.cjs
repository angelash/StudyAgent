#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
require('reflect-metadata');

const root = path.resolve(__dirname, '../..');
const builtApi = path.resolve(process.env.STUDY_PILOT_API_DIST ?? path.join(root, 'apps/api/dist/apps/api/src'));
const fromApi = name => require(path.join(builtApi, name + '.js'));
const { InMemoryStoreService } = fromApi('infrastructure/in-memory-store.service');
const { StudentsService } = fromApi('modules/students/students.service');
const { SourceCourseService } = fromApi('modules/learning/source-course.service');
const { sourceDigest, checkGeneratedCourse } = fromApi('modules/learning/source-course-content');
const { readCourseSelection } = fromApi('modules/learning/source-course-selection');

const design = path.join(root, 'doc/product/primary-school');
const content = require(path.join(design, 'grade4-math-web-content.json'));
const archive = require(path.join(design, 'grade4-math-paper-links.json'));
const papers = new Map(archive.papers.map(paper => [paper.id, paper]));
const importKind = 'import-grade4-math-pilot';
const overviewFor = course => `人教版四年级上册数学教研试点。${course.goal} 课时资料内有教材版本、印刷页与练习参照。`;

function prepareCourse(course, unit) {
  const lessonIds = course.lessons.flatMap(lesson => lesson.parts);
  assert.deepEqual(lessonIds, unit.lessons.map(lesson => lesson.id), `原草稿片段范围不符 ${unit.unit}`);
  const spans = new Map(unit.lessons.map(lesson => [lesson.id, lesson]));
  const sections = course.lessons.map(lesson => {
    const first = spans.get(lesson.parts[0]);
    const last = spans.get(lesson.parts.at(-1));
    const { publisher, edition, isbn } = archive.textbook;
    const locator = `${publisher}《数学》四年级上册，${edition}，ISBN ${isbn}。` +
      `印刷第 ${first.printPages[0]}–${last.printPages[1]} 页，PDF 第 ${first.pdfPages[0]}–${last.pdfPages[1]} 页。`;
    const references = archive.links
      .filter(link => lesson.parts.includes(link.lessonId) && link.status === 'practiceCandidate')
      .map(link => {
        const paper = papers.get(link.paperId);
        const original = link.originalLabel ? `，原题标记 ${link.originalLabel}` : '';
        return `《${paper.title.trim()}》卷内第 ${link.paperItemPosition} 项${original}。${link.reason}`;
      });
    const text = [
      locator,
      `课程片段 ${lesson.parts.join('、')}。${lesson.objective}`,
      `教研摘要。${lesson.concept}`,
      '试卷练习参照',
      ...references,
      ...(references.length ? [] : ['本课使用原创讲练或操作任务。']),
    ].join('\n');
    return { locator, text };
  });
  const result = {
    title: course.title,
    overview: overviewFor(course),
    lessons: course.lessons.map((lesson, index) => ({
      title: lesson.title,
      objective: lesson.objective,
      introduction: lesson.introduction,
      concept: lesson.concept,
      notes: lesson.notes,
      example: { ...lesson.example, board: lesson.notes },
      misconception: { claim: lesson.mistake, correction: lesson.correction, board: lesson.notes.slice(0, 2) },
      transfer: lesson.transfer,
      summary: lesson.example.conclusion,
      takeaways: lesson.notes,
      citations: [{ sourceKey: `src-1-${index + 1}`, quote: sections[index].locator }],
      questions: lesson.questions,
    })),
  };
  return { result, sections: sections.map(section => section.text) };
}

async function importCourse(store, students, courses, student, owner, course, unit) {
  const { result, sections } = prepareCourse(course, unit);
  const requestKey = `grade4-math-pilot-v1:${unit.unit}`;
  const expectedHash = sourceDigest({ result, sections, textbook: archive.textbook.sha256 });
  const previous = store.select('sourceCourses', { studentId: student.id, subject: 'math' })
    .filter(row => row.requests.some(request => request.key === requestKey));
  assert(previous.length <= 1, `试点课已存在多条记录 ${unit.unit}`);
  let view;
  if (previous.length) {
    const row = previous[0];
    assert.equal(row.ownerUserId, owner.id, `导入课程的归属已变化 ${unit.unit}`);
    assert.deepEqual(row.requests.find(request => request.key === requestKey),
      { key: requestKey, hash: expectedHash, kind: importKind }, `导入来源已变化 ${unit.unit}`);
    assert.deepEqual(row.result, checkGeneratedCourse(result, row.sources), `课程内容已变化 ${unit.unit}`);
    view = await courses.get(owner, row.id);
  } else {
    assert(!store.find('sourceCourses', { studentId: student.id, subject: 'math', 'input.title': course.title }),
      `已存在同名课程，需核对原记录 ${unit.unit}`);
    const material = courses.addText(owner, {
      title: `${course.title} · 教材与练习出处`, sections, studentId: student.id, subject: 'math',
      requestKey: `${requestKey}:material`,
    });
    const selected = readCourseSelection(store, students, owner, {
      title: course.title, goal: course.goal, language: 'zh-CN', minutesPerSession: 15,
      modelId: 'auto', targetAtomIds: [], studentId: student.id, subject: 'math',
      selections: [{
        materialId: material.material.id, version: material.version, pages: sections.map((_, index) => index + 1),
      }],
    });
    const checked = checkGeneratedCourse(result, selected.sources);
    const fingerprint = sourceDigest({ input: selected.input, sources: selected.sources, result: checked });
    const now = new Date().toISOString();
    const id = store.nextId('source_course');
    store.append('sourceCourses', {
      id, ownerUserId: owner.id, studentId: student.id, subject: 'math',
      audience: selected.audience, targetGoals: selected.targetGoals, input: selected.input, sources: selected.sources,
      revision: 0, status: 'ready', taskId: null, result: checked, originalResult: structuredClone(checked),
      edits: [], fingerprint, modelName: null, confirmedAt: null, createdAt: now, updatedAt: now,
      requests: [{ key: requestKey, hash: expectedHash, kind: importKind }],
    });
    view = await courses.confirm(owner, id, { expectedRevision: 0, requestKey: `${requestKey}:confirm`, fingerprint });
  }
  assert.equal(view.status, 'active');
  assert.equal(view.sourceStatus, 'current');
  assert.equal(view.formalMeasurementEligible, false);
  return {
    unit: unit.unit, id: view.id, title: view.title, lessons: view.lessonCount,
    firstLessonId: view.lessons[0].id, questions: view.lessons.reduce((count, lesson) => count + lesson.questions.length, 0),
    textbookParts: unit.lessons.length, fingerprint: view.fingerprint, reused: previous.length === 1,
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    'data-dir': { type: 'string' }, student: { type: 'string' }, apply: { type: 'boolean' }, 'read-back': { type: 'boolean' },
  } });
  assert(values.student && values['data-dir'] && !(values['read-back'] && values.apply),
    'Supply --student and --data-dir. Choose --apply, --read-back or preview.');
  assert.equal(process.cwd(), root, 'Run from the StudyAgent checkout.');
  const dataDir = fs.realpathSync(values['data-dir']);
  fs.accessSync(path.join(dataDir, 'study-agent.sqlite3'));
  process.env.NODE_ENV = 'production';
  process.env.STUDY_STORAGE = 'sqlite';
  process.env.STUDY_DATA_DIR = dataDir;
  process.env.STUDY_STORE_STRICT_CONTEXT = 'true';
  const store = new InMemoryStoreService();
  await store.onModuleInit();
  try {
    assert.deepEqual(content.map(course => course.unit), archive.courses.map(unit => unit.unit));
    const students = new StudentsService(store);
    const courses = new SourceCourseService(store, students);
    const run = async () => {
      const student = store.find('students', { id: values.student, grade: 4 });
      assert(student, 'The exact grade-four learner was not found.');
      assert(store.find('learningScopes', { studentId: student.id, subject: 'math', grade: 4 }),
        'The learner does not have the expected mathematics scope.');
      const bindings = store.select('bindings', { studentId: student.id, status: 'active', relation: 'guardian' });
      assert.equal(bindings.length, 1, 'Expected one active guardian for this pilot.');
      const owner = store.find('users', { id: bindings[0].parentUserId, role: 'parent', status: 'active' });
      assert(owner, 'The bound parent account is unavailable.');
      students.assertCanAccessStudent(owner, student.id);
      if (values['read-back']) {
        const available = await courses.list(owner, { studentId: student.id, subject: 'math' });
        for (const course of content) {
          assert.equal(available.filter(row => row.title === course.title && row.status === 'active').length, 1);
        }
      }
      const report = [];
      for (const [index, course] of content.entries()) {
        report.push(await importCourse(store, students, courses, student, owner, course, archive.courses[index]));
      }
      if (values['read-back']) assert(report.every(row => row.reused));
      return report;
    };
    const report = values.apply ? await store.transaction(run) : await store.requestContext(run);
    console.log(JSON.stringify({ mode: values.apply ? 'apply' : values['read-back'] ? 'read-back' : 'preview', courses: report }, null, 2));
  } finally {
    await store.onModuleDestroy();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
