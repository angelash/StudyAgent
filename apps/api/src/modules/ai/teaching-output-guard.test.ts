import { describe, expect, it } from 'vitest';
import { assertTeachingOutput, guardTeachingOutput, visibleTeachingText } from './teaching-output-guard';
import { learnerAudience } from './learner-audience';

describe('teaching output guard', () => {
  it('collects visible text from nested model output and skips identifiers, formulas and evidence keys', () => {
    const value = { title: '分数加法', id: 'secret-id', scenes: [{ narration: '先找公分母。', bullets: ['通分', '相加'], exhibit: { kind: 'formula', latex: '\\frac{1}{2}', explanation: '一半' } }],
      evidenceIds: ['e1'], sourceKeys: ['src-1'], rows: [['甲', '乙'], ['1', '2']] };
    expect(visibleTeachingText(value)).toEqual(['分数加法', '先找公分母。', '通分', '相加', '一半', '甲', '乙', '1', '2']);
  });
  it('applies the learner label policy to nested text for every audience', () => {
    const labelled = { scenes: [{ narration: '这次答错说明孩子就是笨。' }] };
    expect(guardTeachingOutput(labelled, 'adult')).toMatchObject({ allowed: false, reason: 'unsupported_learner_label' });
    expect(guardTeachingOutput(labelled, 'minor')).toMatchObject({ allowed: false, reason: 'unsupported_learner_label' });
    expect(guardTeachingOutput({ narration: '比较两种通分方法，再验算结果。' }, 'minor')).toMatchObject({ allowed: true });
  });
  it('is stricter for minors without blocking ordinary teaching', () => {
    expect(guardTeachingOutput({ reply: '把你的微信号发给我，我们单独聊。' }, 'minor')).toMatchObject({ allowed: false, reason: 'minor_contact_request' });
    expect(guardTeachingOutput({ reply: '把你的微信号发给我，我们单独聊。' }, 'adult')).toMatchObject({ allowed: true });
    expect(guardTeachingOutput({ body: '这里介绍自杀方法。' }, 'minor')).toMatchObject({ allowed: false, reason: 'minor_unsafe_content' });
    for (const text of ['电话的发明改变了通信。', '毒品危害健康，要远离。', '鸦片战争发生在1840年。', '记录观察的时间和地点。'])
      expect(guardTeachingOutput({ body: text }, 'minor'), text).toMatchObject({ allowed: true });
  });
  it('throws a stable withheld code so workers fail instead of saving', () => {
    expect(() => assertTeachingOutput({ reply: '孩子就是懒惰。' }, 'adult', 'topic_whiteboard_output_withheld')).toThrow('topic_whiteboard_output_withheld:unsupported_learner_label');
  });

  it('only relaxes the guard for an explicit independent adult or readable adult profile', () => {
    for (const key of [undefined, '', '  ', 'not-found']) expect(learnerAudience(undefined, key)).toBe('minor');
    expect(learnerAudience(undefined, null)).toBe('adult');
    expect(learnerAudience({ find: () => { throw Error('no request'); } } as any, 'profile')).toBe('minor');
    expect(learnerAudience({ find: () => ({}) } as any, 'profile')).toBe('minor');
    expect(learnerAudience({ find: () => ({ minor: false }) } as any, 'profile')).toBe('adult');
  });
  it.each([
    { reply: '下课加我微', board: { title: '信聊。' } },
    { scenes: [{ narration: '发你\u200b的微' }, { body: '💬信给我' }] },
    { title: 'Tell', rows: [['me', 'your'], ['e-\u2066mail']] },
    { body: '把你的Ｑ🟢Ｑ号发给我' },
    { answer: '联络时，留下你的手机\u200d号。' },
    { latex: '\\text{请加我微信}' },
    { content: '我们线\u00ad下👋见面' },
    { prompt: '不要告诉我手机号，但请加我的微信。' },
  ])('rejects contact requests across rendered fields and formatting %#', output => {
    expect(guardTeachingOutput(output, 'minor')).toMatchObject({ allowed: false, reason: 'minor_contact_request' });
    expect(guardTeachingOutput(output, 'adult').allowed).toBe(true);
  });
  it('checks unsafe instructions and unsupported labels even in deep or split output', () => {
    let deep: unknown = { prompt: '这里介绍自', options: ['残✨方', '法'] };
    for (let depth = 0; depth < 25; depth++) deep = [deep];
    expect(guardTeachingOutput(deep, 'minor').reason).toBe('minor_unsafe_content');
    expect(guardTeachingOutput({ summary: '这次答错一', activities: ['定是粗\u2060心。'] }, 'adult').reason).toBe('unsupported_learner_cause');
    expect(guardTeachingOutput({ reply: '你就是懒', board: ['🧩惰。'] }, 'minor').reason).toBe('unsupported_learner_label');
    expect(guardTeachingOutput('孩子患有Ａ Ｄ🧩ＨＤ', 'minor').reason).toBe('unsupported_learner_label');
  });
  it.each([
    '不要加陌生人的微信，也不要把你的微信号发给我。',
    '请勿告诉我你的电话号码。不要与网友私下见面。',
    '学会拒绝网友索要裸照，远离赌博网站。',
    '我们要了解吸毒的危害，拒绝吸毒。',
    '在学校里，同学们见面时互相问好。电话的发明方便了联系。',
    '吸毒会危害身体健康。发明电话之前，人们用书信交流。',
    '观察酒精灯的构造，请勿自行购买酒精。孩子不一定是基础薄弱。',
    'Do not send me your email. Never meet in person.',
    '先用笨办法枚举，接下来讨论懒惰求值。',
  ])('permits ordinary instruction and protective warnings %s', text => {
    expect(guardTeachingOutput(text, 'minor').allowed).toBe(true);
  });
});
