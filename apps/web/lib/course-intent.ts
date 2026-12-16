// The query string carries navigation only. A draft never authorizes a course or a model request.
type Selection = Record<string,{version:string;pages:number[]}>;
export type MaterialDraft = {
  topic:string; title:string; goal:string; choices:Selection; language:'source'|'zh-CN'|'en'; minutes:number;
  plan?:string; roles?:Record<string,string>;
};
export function intentKey(actor:string,student:string,subject:string) {
  return 'study.course-intent.v1:'+JSON.stringify([actor,student,student?subject:null]);
}
export function recallTopic(key:string) {
  try { return sessionStorage.getItem(key)?.slice(0,2000) ?? ''; } catch { return ''; }
}
export function rememberTopic(key:string,topic:string) {
  try {
    if (topic) sessionStorage.setItem(key,topic);
    else sessionStorage.removeItem(key);
    return true;
  } catch { return false; }
}
export function saveMaterialDraft(key:string,value?:MaterialDraft) {
  try {
    if (value) sessionStorage.setItem(key+':material',JSON.stringify(value));
    else sessionStorage.removeItem(key+':material');
    return true;
  } catch { return false; }
}
export function recallMaterialDraft(key:string,topic:string) {
  try {
    const saved:MaterialDraft = JSON.parse(sessionStorage.getItem(key+':material')||'null');
    if (saved && saved.topic===topic && typeof saved.title==='string' && typeof saved.goal==='string'
      && saved.title.length<=180 && saved.goal.length<=1000 && saved.choices && typeof saved.choices==='object'
      && ['source','zh-CN','en'].includes(saved.language) && [5,10,15,20,30,45,60].includes(saved.minutes)) return saved;
  } catch { /* Ignore a malformed draft, never infer page selection. */ }
}
export const studyPlans = ['自主学习','跟随学校进度','考前冲刺'];
export const resourceRoles = ['学习资料','教学大纲','课堂课件','作业与习题'];
export function restoreSelection(draft:Selection,files:Array<{version:string;material:{id:string;pages:Array<{page:number}>}}>) {
  const result:Selection = {};
  for (const item of files) {
    const selected = draft[item.material.id];
    if (!selected || item.version!==selected.version || !Array.isArray(selected.pages)) continue;
    const available = new Set(item.material.pages.map(row=>row.page));
    if (selected.pages.length && selected.pages.length<=120 && selected.pages.every(page=>available.has(page))) {
      result[item.material.id] = {version:item.version,pages:[...new Set(selected.pages)]};
    }
  }
  return result;
}
export function planNote(plan:string,roles:Record<string,string>,ids:string[]) {
  const label = plan===studyPlans[1]?'按教学大纲和课件顺序讲解，用作业检查理解。':
    plan===studyPlans[2]?'先辨认考试范围与薄弱点，再用变式检查。':'';
  const mapping = ids.flatMap((id,index)=>resourceRoles.slice(1).includes(roles[id])?['第'+(index+1)+'份为'+roles[id]]:[]);
  return [label,...mapping].filter(Boolean).join(' ');
}
