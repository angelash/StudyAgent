// Synthetic QA material only. The fixture checks routing and persistence, not live model quality.
const topic = '用生活实例理解平均数';
const title = '三天的阅读时间怎样平均分';
const objective = '解释平均数为什么是总量除以份数，能判断零值是否要计入。';
const overview = '从阅读记录出发，用移多补少和算式两种方法求平均数，再检查漏掉一天会怎样。';
const quote = '周一读了6分钟，周二读了9分钟，周三读了15分钟。三天共读30分钟。';
function research() {
  return [{ title: '合成练习材料 · 三天阅读记录', url: 'https://example.org/qa/reading-minutes',
    kind: 'search_excerpt', retrievedAt: new Date().toISOString(),
    content: quote + '把总时间平分到三天，平均每天读10分钟。已知某天没有阅读，应记为0分钟。没有记录的日期则需要先核实。' }];
}

function reply(context, message) {
  if (context.prompt === topic) return { title: topic, overview, questions: [{
    id: 'start', title: '你想先弄清什么？', kind: 'single', options: [
      { id: 'meaning', label: '平均分的含义' }, { id: 'days', label: '天数怎样确定' },
    ],
  }] };
  const task = JSON.parse(message);
  if (task.stage === 'review') return { decision: 'pass', issues: [], changes: null, questionChanges: [] };
  const sourceKey = context.sources[0].sourceKey;
  if (task.stage === 'outline') return {
    title: topic, overview, scopeNote: '本次使用合成阅读记录，练习平均数的含义和分母的选择。', uncoveredSourceKeys: [],
    units: [{ title: '把总量平均分', objective, lessonIndices: [0] }],
    lessons: [{ title, objective, focus: '保持总时间不变，比较每天的实际时长和平均时长。', sourceKeys: [sourceKey] }],
  };
  if (task.stage !== 'lesson' || task.lessonIndex !== 0) throw Error('Unexpected average fixture stage');
  return {
    title, objective,
    introduction: '周三读得最久。猜一猜，如果每天都读同样久，能保持三天的总时间不变吗？',
    concept: '平均数表示把总量平分给每一份后，每份得到的量。求平均每天的阅读时间，要用总分钟数除以天数。',
    notes: ['总时间保持不变', '平均每天的时间 = 总分钟数 ÷ 天数'],
    example: {
      scenario: quote,
      steps: ['用三排小方格表示每天读的分钟数，每格代表1分钟。',
        '从第三排移4格给第一排，再移1格给第二排，三排都变成10格。',
        '用算式核对，6 + 9 + 15 = 30，30 ÷ 3 = 10。'],
      board: ['原来　6　9　15', '平分后　10　10　10', '验算　10 × 3 = 30（分钟）'],
      conclusion: '平均每天读10分钟，即使三天中没有一天正好读10分钟。',
    },
    misconception: {
      claim: '周四没有读书，算四天的日均时间时仍然除以3。',
      correction: '周四读了0分钟，也是这四天中的一天。日均时间是30 ÷ 4 = 7.5分钟。若只是忘记记录，不能直接当作0分钟。',
      board: ['已知没读，计入0分钟', '没有记录，先确认实际时长'],
    },
    transfer: '换成一周每天步行的分钟数。想想哪些天需要记为零，哪些天还要补记。',
    summary: '先圈出统计范围，再把总量平分到范围内的每一天。',
    takeaways: ['总量除以份数', '零值和缺失记录要分开'],
    citations: [{ sourceKey, quote }],
    questions: [
      { prompt: '三天分别步行8分钟、12分钟、25分钟，平均每天步行多少分钟？',
        options: ['12分钟', '15分钟', '20分钟', '45分钟'], answer: 1,
        explanation: '三天共步行45分钟，45 ÷ 3 = 15，平均每天步行15分钟。',
        hints: ['先合计三天步行的时间。', '把总时间平均分成三份。'] },
      { prompt: '四天跑步记录为2千米、0千米、3千米、7千米，求四天的日均距离，应除以几？',
        options: ['4', '3', '2', '12'], answer: 0,
        explanation: '没有跑步的那天也计入四天。12 ÷ 4 = 3，平均每天跑3千米。',
        hints: ['看清统计的是哪几天。', '零千米也代表一天的实际记录。'] },
      { prompt: '想知道两天平均用水量。第一天用了12升，第二天忘了记录，应该怎么办？',
        options: ['把第二天当作0升', '直接填12升', '先核实第二天的用水量', '只用第一天除以2'], answer: 2,
        explanation: '缺失记录不能说明实际用量为零。补齐第二天的用量，才能合计并除以2。',
        hints: ['第二天确定没有用水吗？', '先判断是否知道完整的总量。'] },
    ],
  };
}
module.exports = { topic, research, reply };
