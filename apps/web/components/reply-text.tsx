import * as React from 'react';

// Display only. Keep the original message intact for receipts and exports.
// Leave code and maths alone, including Python powers and negative numbers.
export function ReplyText({ text }: { text: string }) {
  if (!text.includes('**') && !/^[*+-] [\p{L}]/mu.test(text)) return <>{text}</>;
  const lines = text.split('\n');
  let fence = '';
  return <>{lines.map((line, index) => {
    const marker = line.trimStart().match(/^(?:\x60{3}|~~~|\$\$|\\\[)/)?.[0];
    const literal = Boolean(fence || marker);
    if (fence) {
      if (line.trimEnd().endsWith(fence)) fence = '';
    } else if (marker) {
      const closing = marker === '\\[' ? '\\]' : marker;
      if (!line.trimStart().slice(marker.length).includes(closing)) fence = closing;
    }
    const content = literal || /[\x60$]|\\\(|\\\[/.test(line) ? line :
      line.replace(/^([*+-]) (?=\p{L})/u, '• ')
        .split(/(?<![\w*])\*\*([^\s*](?:[^*]*[^\s*])?)\*\*(?![\w*])/g)
        .map((part, i) => i % 2 ? <b key={i}>{part}</b> : part);
    return <React.Fragment key={index}>{index > 0 && '\n'}{content}</React.Fragment>;
  })}</>;
}
