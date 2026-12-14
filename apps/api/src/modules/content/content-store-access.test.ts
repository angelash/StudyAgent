import type { KnowledgePoint, Question, QuestionSourceRecord, TextbookVolume } from '@study-agent/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { DomainEventBusService } from '../../infrastructure/domain-event-bus.service';
import { InMemoryStoreService, type InMemoryUserAccount } from '../../infrastructure/in-memory-store.service';
import type { QuestionImportService } from '../question-workspace/question-import.service';
import type { QuestionWorkspaceService } from '../question-workspace/question-workspace.service';
import { ContentService } from './content.service';
import { QuestionCoverageService } from './question-coverage.service';

const admin: InMemoryUserAccount = {
  id: 'test-admin', role: 'admin', status: 'active', displayName: '测试', principal: 'test', passwordHash: '',
};
const point: KnowledgePoint = {
  id: 'first', subject: 'math', name: '数的认识', gradeBand: '1', status: 'published',
  difficultyLevel: 1, parentId: null, lessonId: null,
};
const question: Question = {
  id: 'mapped', subject: 'math', type: 'objective', status: 'published',
  stem: '1+1', answer: 2, analysis: '测试', difficultyLevel: 1, knowledgePointIds: [point.id],
};

function fixture() {
  const store = new InMemoryStoreService();
  const workspace = {} as QuestionWorkspaceService;
  const content = new ContentService(store, {} as DomainEventBusService, workspace);
  const coverage = new QuestionCoverageService(store, content, workspace, {} as QuestionImportService);
  return { store, content, coverage };
}

describe('scoped content and question coverage', () => {
  it('replaces placeholders only for the requested book and preserves linked lessons across reads', async () => {
    const { store, content } = fixture();
    await store.transaction(() => {
      for (const id of ['a', 'b']) {
        const volume: TextbookVolume = {
          id, subject: 'math', grade: 1, term: 'first', status: 'published',
          publisherVersion: 'test', displayName: '同名教材', sourcePath: 'builtin://' + id,
        };
        store.append('textbookVolumes', volume);
        store.append('textbookUnits', { id: 'unit-' + id, volumeId: id, title: '默认单元', sortOrder: 1 });
        store.append('textbookLessons', { id: 'lesson-' + id, unitId: 'unit-' + id, title: volume.displayName, sortOrder: 1 });
      }
      store.append('knowledgePoints', { ...point, lessonId: 'lesson-b' });
      store.append('questions', { ...question, subject: 'english', status: 'draft' });
      const tree = content.getVolumeTree('a');
      expect(tree.units.length).toBeGreaterThan(0);
      expect(store.find('textbookUnits', { id: 'unit-a' })).toBeUndefined();
      expect(store.find('textbookLessons', { id: 'lesson-a' })).toBeUndefined();
      expect(content.getVolumeTree('a')).toEqual(tree);
      expect(content.getVolumeTree('b').units[0].lessons[0].id).toBe('lesson-b');
      expect(content.getVolumeKnowledgePoints('b').map((row) => row.id)).toEqual([point.id]);
      content.ensureVolumeSampleQuestions('b');
      expect(store.inspect('questions')).toHaveLength(1);
    });
  });

  it('persists merged mappings on existing published questions without counting them as new', async () => {
    const { store, content, coverage } = fixture();
    vi.spyOn(content, 'importTextbooks').mockReturnValue({ importedCount: 0, volumes: [] });
    await store.transaction(async () => {
      store.append('knowledgePoints', structuredClone(point), { ...point, id: 'second' });
      store.append('questions', structuredClone(question), { ...question, id: 'draft', status: 'draft' },
        { ...question, id: 'other', subject: 'english' });
      const result = await coverage.backfillQuestionCoverage(admin, { subject: 'math', minQuestionsPerKnowledgePoint: 1 });
      expect(result.subjects[0]).toMatchObject({
        knowledgePointCount: 2, knowledgeGroupCount: 1, belowTargetKnowledgePointCount: 0,
        generatedPublishedQuestionCount: 0, generatedDraftQuestionCount: 0,
      });
    });
    await store.transaction(() => {
      expect(content.getPublishedQuestions('math', ['second']).map((row) => row.id)).toEqual(['mapped']);
      expect(store.find('questions', { id: 'other' })?.knowledgePointIds).toEqual(['first']);
      expect(store.find('questions', { id: 'draft' })?.knowledgePointIds).toEqual(['first']);
    });
  });

  it('keeps stored order and includes sources past the selector limit, counting each question once per point', async () => {
    const { store, content, coverage } = fixture();
    await store.transaction(() => {
      store.append('knowledgePoints', structuredClone(point), { ...point, id: 'second' });
      const ids = Array.from({ length: 10_000 }, (_, i) => 'item-' + i);
      const points = content.getKnowledgePointsByIds(['second', ...ids, 'first', 'second']);
      expect(points.map((row) => row.id)).toEqual(['first', 'second']);
      store.append('questions', { ...question, knowledgePointIds: ['first', 'first'] });
      for (const id of ids) store.append('questions', { ...question, id, status: 'draft' });
      const source: QuestionSourceRecord = {
        questionId: 'mapped', sourceType: 'internal_authoring', sourceName: '测试', sourcePathOrUrl: 'internal://test',
        licenseClass: 'A_INTERNAL', licenseName: null, importJobId: null, reviewStatus: 'approved', notes: '知识点补齐服务',
      };
      store.append('questionSources', source, { ...source, questionId: 'item-9999', importJobId: 'job' });
      expect(coverage.getCoverageSummary(admin, 'math', 2).subjects[0]).toMatchObject({
        publishedQuestionCount: 1, draftQuestionCount: 10_000, belowTargetKnowledgePointCount: 2,
        generatedPublishedQuestionCount: 1, generatedDraftQuestionCount: 1,
      });
    });
  });
});
