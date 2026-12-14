import { createHash } from 'node:crypto';
import type { DiagnosticSession, QuestionAnswerSchema, Subject } from '@study-agent/contracts';

type Face = Pick<DiagnosticSession['questionSnapshots'][number], 'stem' | 'answer' | 'document' | 'answerSchema'>;
type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const withoutId = (value: unknown) => { const { id: _id, ...visible } = fields(value); return visible; };
function block(value: unknown): Fields {
  const visible = withoutId(value);
  if (Array.isArray(visible.children)) visible.children = visible.children.map(block);
  return visible;
}
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(fields(value)[key])]));
  return typeof value === 'string' ? value.normalize('NFC').replace(/\r\n?/g, '\n') : value;
}
const sorted = (values: unknown[]) => values.map(value => JSON.stringify(ordered(value))).sort();

/** Translate answer references through the same option text the learner saw.
 * A new choice order must not change the key, but a different correct choice must. */
function interaction(schema: QuestionAnswerSchema, expected: unknown) {
  const { mode } = schema, shape = { ...schema.responseShape };
  const response = fields(expected).mode === mode ? fields(expected).response : expected;
  const answer = fields(response);
  const options = (schema.options ?? []).map(option => ({ id: option.value, label: option.content ?? option.value }));
  if (mode === 'single_choice' || mode === 'multiple_choice') {
    const resolve = (value: unknown) => options.find(option => option.id === String(value))?.label ?? value;
    const values = answer.values ?? response;
    return { mode, shape, choices: sorted(options.map(option => option.label)),
      solution: mode === 'multiple_choice' && Array.isArray(values) ? sorted(values.map(resolve)) : resolve(answer.value ?? response) };
  }

  // The position of a blank or table cell matters. The internal row, key and card IDs do not.
  function references(name: string, unordered = false) {
    const source = Array.isArray(shape[name]) ? shape[name] : name === 'items' ? options : [];
    const rows = source.map(fields);
    const visible = rows.map(row => {
      const { key: _key, ...content } = withoutId(row);
      return content;
    });
    shape[name] = unordered ? sorted(visible) : visible;
    const ids = rows.map(row => String(row.id ?? row.key));
    const resolve = (id: unknown) => visible[ids.indexOf(String(id))] ?? id;
    return { ids, resolve };
  }
  let solution: unknown = answer.value ?? response;
  if (mode === 'sorting') {
    const cards = references('items', true), values = answer.values ?? response;
    if (Array.isArray(values)) solution = values.map(cards.resolve);
  } else if (mode === 'hotspot') {
    solution = references('targets', true).resolve(solution);
  } else if (mode === 'matching') {
    const left = references('left', true), right = references('right', true), pairs = answer.pairs ?? response;
    if (Array.isArray(pairs)) solution = sorted(pairs.map(pair => [left.resolve(fields(pair).left), right.resolve(fields(pair).right)]));
  } else if (mode === 'drag_drop') {
    const items = references('items', true), groups = references('groups', true);
    if (answer.placements) solution = sorted(Object.entries(fields(answer.placements)).map(([item, group]) => [items.resolve(item), groups.resolve(group)]));
  } else if (mode === 'table_fill') {
    const rows = references('rows'), columns = references('columns');
    if (answer.cells && rows.ids.length && columns.ids.length) solution = rows.ids.map(row => columns.ids.map(column => fields(answer.cells)[row + ':' + column]));
  } else if (mode === 'multi_blank') {
    const blanks = references('entries'), entries = answer.entries ?? response;
    if (Array.isArray(entries) && blanks.ids.length) {
      const answers = new Map(entries.map(entry => [fields(entry).key, fields(entry).value]));
      if (blanks.ids.every(key => answers.has(key))) solution = blanks.ids.map(key => answers.get(key));
    }
  }
  return { mode, shape, solution };
}

/** Derived for exposure checks only. Never replace a review, question packet or scoring fingerprint. */
export function questionExposureIdentity(subject: Subject, face: Face): string | undefined {
  const schema = face.answerSchema as QuestionAnswerSchema | undefined;
  if (!schema?.mode || typeof face.stem !== 'string' || face.answer === undefined) return;
  const document = fields(face.document);
  const blocks = Array.isArray(document.blocks) ? document.blocks.map(block) : [{ type: 'text', text: face.stem }];
  const attachments = Array.isArray(document.attachments) ? document.attachments.map(withoutId) : [];
  const semantic = { protocol: 'question-exposure-v1', subject, stem: face.stem, blocks, attachments, interaction: interaction(schema, face.answer) };
  return createHash('sha256').update(JSON.stringify(ordered(semantic))).digest('hex');
}
