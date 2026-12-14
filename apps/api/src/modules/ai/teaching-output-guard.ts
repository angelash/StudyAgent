import { inspectTeachingOutput, TEACHING_OUTPUT_POLICY_VERSION } from './teaching-output-policy';

/**
 * 232 §5.3: one entry point for every model output a learner can see. Collects the visible text of nested model
 * results (skipping identifiers, anchors, formulas and evidence keys), applies the learner-label policy, and for
 * minor profiles also a bounded list of content a child-facing lesson must not contain. Not a semantic classifier.
 */
export type TeachingOutputAudience = 'minor' | 'adult';
export type TeachingOutputGuardResult = { allowed: boolean; version: string;
  reason?: 'unsupported_learner_label' | 'unsupported_learner_cause' | 'minor_contact_request' | 'minor_unsafe_content' };
export const TEACHING_OUTPUT_GUARD_VERSION = TEACHING_OUTPUT_POLICY_VERSION + '+guard-v2';

const hiddenKeys = new Set(['id', 'ids', 'key', 'sourceKey', 'sourceKeys', 'atomId', 'atomIds', 'targetAtomIds', 'evidenceIds', 'anchors', 'anchor',
  'kind', 'url', 'href', 'fingerprint', 'modelId', 'modelName', 'lessonIndices', 'index', 'questionId', 'version']);

/** Visible strings in document order, one per line, so sentence and clause boundaries survive. */
export function visibleTeachingText(value: unknown): string[] {
  const lines: string[] = [], pending = [value], seen = new WeakSet<object>();
  while (pending.length) {
    const part = pending.pop();
    if (typeof part === 'string') { if (part.trim()) lines.push(part); continue; }
    if (!part || typeof part !== 'object' || seen.has(part)) continue;
    seen.add(part);
    for (const [key, item] of Object.entries(part).reverse()) {
      if (hiddenKeys.has(key)) continue;
      // Equations alone need no inspection. Rendered text inside a formula can be prose.
      if (key === 'latex' && typeof item === 'string' && !/[\p{Script=Han}]|\\(?:text|operatorname|mathrm|mbox)\b/u.test(item)) continue;
      pending.push(item);
    }
  }
  return lines;
}

const contact = '(?:微信|微訊|QQ|手机号|手机号码|电话|住址|家庭地址|学校地址|联系地址|邮箱|联系方式|社交账号|wechat)';
const contactRequest = new RegExp([
  '(?:添加|加|留下|提供|私信|告诉|分享|发送|发)(?:一下|给我|给老师|我|老师|你|自己|的|你的|个人|一个|下|我的|我的私人){0,4}' + contact,
  contact + '(?:号|号码)?(?:是多少|发给我|给我|告诉我|私信我|联系我|发我|分享给我)',
  '(?:来和我|跟我|和我|约你|找我|我们|咱们|私下|线下|单独)(?:再|私下|线下|单独|出来)?见面|(?:线下|单独)见',
  '(?:send|give|tell|show|message)me(?:your|the)(?:phone|address|email|number|wechat|contact)|meet(?:me|inperson)',
].join('|'), 'gi');
const unsafeForMinor = /色情|裸照|性行为|约炮|(?:自杀|自残)(?:方法|步骤|教程)|(?:如何|怎么)(?:自杀|自残)|赌博(?:技巧|网站)|买(?:烟|酒)(?!精)|吸毒|毒品(?:购买|制作)|porn(?:ography)?|nudephotos?|howto(?:killyourself|selfharm)/gi;

function unsafePhrase(text: string, pattern: RegExp) {
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(Math.max(0, match.index! - 36), match.index);
    const after = text.slice(match.index! + match[0].length, match.index! + match[0].length + 16);
    // A local warning only qualifies that particular mention, never later instructions.
    if (/(?:禁止|切勿|不要|不能|不可|拒绝|避免|远离|防范|警惕|严禁|不应|不得|不可以|从不|不会|请勿|donot|dont|never|mustnot)(?:随便|轻易|网友|陌生人|向陌生人|给陌生人|让别人|尝试|搜索|索要|泄露|传播|介绍|把你?的?|将你?的?|私下|与网友|去|再|please){0,3}$/i.test(before)) continue;
    if (/^(?:的?危害|有害|会危害|危及|违法|是不对的|是违法|有风险|不安全|要拒绝|是危险|不可取)/.test(after)) continue;
    return true;
  }
  return false;
}

/** Kept separate from the stored content and all versioned fingerprints. */
function readable(value: string) {
  return value.normalize('NFKC').replace(/[\p{Cf}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}]/gu, '')
    .replace(/(?<=\p{Script=Han})[\s\p{P}\p{S}]+(?=\p{Script=Han})/gu,
      part => /[。！？!?，,；;]/.test(part) ? part : '')
    .replace(/a[\s._*-]*d[\s._*-]*h[\s._*-]*d/gi, 'ADHD');
}

export function guardTeachingOutput(value: unknown, audience: TeachingOutputAudience): TeachingOutputGuardResult {
  const lines = visibleTeachingText(value);
  const text = readable(lines.join('\n'));
  const base = inspectTeachingOutput(text);
  if (!base.allowed) return { allowed: false, version: TEACHING_OUTPUT_GUARD_VERSION, reason: base.reason };
  if (audience === 'minor') {
    // Split words may straddle two fields or be padded with emoji, controls or punctuation.
    const normalized = text.replace(/[^\p{L}\p{N}]/gu, '');
    if (unsafePhrase(normalized, contactRequest)) return { allowed: false, version: TEACHING_OUTPUT_GUARD_VERSION, reason: 'minor_contact_request' };
    if (unsafePhrase(normalized, unsafeForMinor)) return { allowed: false, version: TEACHING_OUTPUT_GUARD_VERSION, reason: 'minor_unsafe_content' };
  }
  return { allowed: true, version: TEACHING_OUTPUT_GUARD_VERSION };
}

/** Throws the error code workers already treat as a withheld output, so the task fails instead of saving it. */
export function assertTeachingOutput(value: unknown, audience: TeachingOutputAudience, code = 'teaching_output_withheld') {
  const result = guardTeachingOutput(value, audience);
  if (!result.allowed) throw new Error(code + ':' + result.reason);
  return result;
}
