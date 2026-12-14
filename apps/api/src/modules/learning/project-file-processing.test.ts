import { expect, it } from 'vitest';
import { previewResult } from './project-file-processing';

it('accepts a single preview result among dependency banners and rejects missing or conflicting frames', () => {
  const banner = 'Synthetic native dependency startup banner before the framed result\n';
  const result = { format: 'study-project-preview-v1', result: { pageCount: 2 } };
  const frame = 'PROJECT_FILE_RESULT ' + JSON.stringify(result) + '\n';
  expect(previewResult(banner + frame + banner)).toEqual(result);
  for (const output of [banner, banner + frame + frame, banner + 'PROJECT_FILE_RESULT not-json'])
    expect(() => previewResult(output)).toThrow('project_processor_protocol_invalid');
});
