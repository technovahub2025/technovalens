const listItem = /^\s*(?:[-*+]\s+|\d+\.\s+)(.+)$/;
const heading = /^#{1,6}\s+(.+)$/;

function inline(text) {
  return text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <em key={index}>{part.slice(1, -1)}</em>;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  });
}

function cells(line) {
  return line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|'));
}

// Model and document content is rendered only as text and React elements.
export default function ChatMarkdown({ text }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i].trim();
    const title = line.match(heading);
    if (!line) {
      i++;
    } else if (title) {
      blocks.push(<h4 key={i}>{inline(title[1])}</h4>);
      i++;
    } else if (line.includes('|') && lines[i + 1]?.includes('|') && cells(lines[i + 1]).every(cell => /^:?-{3,}:?$/.test(cell))) {
      const key = i;
      const headers = cells(line);
      const rows = [];
      i += 2;
      while (lines[i]?.includes('|')) rows.push(cells(lines[i++]));
      blocks.push(
        <div className="table-wrap" key={key}>
          <table>
            <thead><tr>{headers.map((cell, j) => <th scope="col" key={j}>{inline(cell)}</th>)}</tr></thead>
            <tbody>{rows.map((row, j) => (
              <tr key={j}>{headers.map((_, k) => <td key={k}>{inline(row[k] || '')}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      );
    } else if (listItem.test(line)) {
      const key = i;
      const ordered = /^\d+\./.test(line);
      const List = ordered ? 'ol' : 'ul';
      const items = [];
      while (listItem.test(lines[i]) && /^\s*\d+\./.test(lines[i]) === ordered) {
        items.push(<li key={i}>{inline(lines[i++].match(listItem)[1])}</li>);
      }
      blocks.push(<List key={key}>{items}</List>);
    } else {
      const key = i;
      const paragraph = [lines[i++]];
      while (lines[i]?.trim() && !heading.test(lines[i].trim()) && !listItem.test(lines[i]) && !lines[i].includes('|')) {
        paragraph.push(lines[i++]);
      }
      blocks.push(<p key={key}>{inline(paragraph.join('\n'))}</p>);
    }
  }
  return <div className="chat-markdown">{blocks}</div>;
}
