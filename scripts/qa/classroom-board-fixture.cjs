// Synthetic teaching only. Parsed by the real protocol; no provider call or student data.
exports.classroomQuickCheckFixture = function() {
  return {
    prompt:'要比较两次结果，第一步应该做什么？',
    options:['直接认定原因','先核对两次的条件','只记下更大的结果'],correctIndex:1,
    explanation:'先确认条件是否一致，才能知道哪些差异可以比较。',
    optionFeedback:['直接认定原因会漏掉两次条件不同的可能。','先核对条件能排除无关差异。','只记较大结果会丢掉另一次观察，无法对照。'],
    transfer:{
      prompt:'比较两条路线是否省时，应该怎么做？',
      options:['固定出行方式与时段再比较','只看一次最短用时','选择名字更短的路线'],correctIndex:0,
      optionFeedback:['控制出行方式和时段，让路线成为比较重点。','一次最短时间可能受当天路况影响。','路线名称的长短和出行时间没有必然关系。'],
      explanation:'出行方式与时段也会影响时间，固定它们可以减少其他因素的干扰。'
    }
  };
};
exports.classroomBoardFixture = function(message = '') {
  if (!message.includes('[board-')) return {reply:'先明确条件。再比较一个新例子。最后用自己的话解释结论。',evidenceIds:[],board:{
    title:'对照条件与结论',points:['固定条件后比较例子','用自己的话检查理解'],diagram:null,table:null,formulas:[],
    anchors:{points:['明确条件','用自己的话'],tableRows:[],formulas:[]}}};
  const xss = message.includes('[board-xss]');
  return {reply:'先固定总量。第一种分法是十二颗分成三组。第二种分法是十二颗分成四组。平均每份等于总量除以份数。',evidenceIds:[],board:{
    title:'平均分的两种分法',points:['固定总量，比较份数','用总量除以份数检查每份数量'],diagram:null,
    table:{title:'同一总量的两种分法',headers:['总量','份数','每份'],rows:[[xss?'<img src=x onerror="window.__boardXss=1">':'12','3','4'],['12','4','3']]},
    formulas:[{label:'平均每份',latex:xss?String.raw`\text{<img src=x onerror=alert(1)>}`:String.raw`\bar{x}=\frac{T}{n}`,meaning:'总量除以份数，份数必须大于零。'}],
    anchors:{points:['固定总量','平均每份等于'],tableRows:['第一种分法','第二种分法'],formulas:['平均每份等于']}}};
};
