import { isSocialQuestion } from './chat-context.js';

const followUp = /^(?:yes|no|sure|okay|ok|continue|go on|what (?:about|else)|tell me more|explain (?:that|this|it|the result)|why\b|how so|give me (?:a |more )?detail(?:ed explanation)?\b|show (?:me )?(?:more|it|that|them)\b)/iu;
const explicitLanguage = /^(?:(?:please|can you|could you)\s+)?(?:(?:translate|rewrite|say|answer|reply|explain|switch)\s+(?:(?:it|that|this|the (?:last|previous) (?:answer|response))\s+)?(?:in|into|to)\s+|in\s+)?(?:tamil|tanglish|english)(?:[\s.!?]+(?:please|la\b.*|sollu(?:nga)?))?[.!?]*$|^(?:தமிழில்|ஆங்கிலத்தில்)(?:\s|[.!?]|$)/iu;

export function conversationIntent(question, { documentKind } = {}) {
  const text = question.trim().replace(/^(?:please|could you|can you)\s+/i, '');
  if (isSocialQuestion(text)) return 'social';
  if (/\b(?:explain|translate|rewrite|say|put)\b.*\b(?:in|into)\s+(?:simple\s+)?(?:tamil|tanglish|english)\b/i.test(text)) return 'rewrite';
  if (/^(?:make|keep) (?:it|that|the (?:report|summary|answer))\s+(?:short\w*|brief\w*|concise|simpl\w*|(?:more\s+)?professional)(?:\s*(?:,|and)\s*(?:short\w*|brief\w*|concise|simpl\w*|(?:more\s+)?professional))*[.!?]*$/iu.test(text)) return 'rewrite';
  if (explicitLanguage.test(text) || /^(?:translate (?:it|that|this|the (?:last|previous) (?:answer|response))|(?:make|keep) (?:it|that) (?:short\w*|brief\w*|simpl\w*|more detailed)|(?:show|put|format|present) (?:it|that|them|the results?) (?:as|in|into) (?:a )?table|(?:shorten|simplify|rephrase) (?:it|that|the (?:last|previous) (?:answer|response))|(?:shorter|more concise|less detail|(?:a )?table (?:format )?please))[.!?]*$/iu.test(text)) return 'rewrite';
  if (/\b(?:sum[m]?ari[sz]e|summary|overview|highlights|key findings)\b|\bkey points\b|சுருக்கம்|\bsurukkam\b/iu.test(text) && !/\b(?:order id|row count|how many|where\s+[^=]+=)/i.test(text)) return 'summary';
  if (/\b(?:what (?:this|the) (?:excel (?:file|workbook)|spreadsheet|worksheet|workbook|sheet) is about|what is (?:this|the) (?:excel (?:file|workbook)|spreadsheet|worksheet|workbook|sheet) about)\b/i.test(text)) return 'summary';
  if (/\b(?:prepare|create|write|give|generate|produce|draft|provide)\b.*\b(?:a |the )?(?:\w+ )?report\b|^(?:business|operations|management|performance|project|detailed|executive) report\b/i.test(text)) return 'report';
  if (documentKind === 'pdf' && /^how\b.*\b(?:those|these|that|them|it)\b/i.test(text)) return 'follow-up';
  if (followUp.test(text) || /\b(?:his|her|their)\s+(?:pending\s+|active\s+|completed\s+)?(?:projects?|work|orders?)\b/i.test(text)) return 'follow-up';
  if (/^(?:compare|comparison|explain|interpret|assess|evaluate|recommend|discuss|describe)\b/i.test(text) && !/\b(?:compare|comparison)\b.*\b(?:total|average|count|minimum|maximum)\b/i.test(text)) return 'analysis';
  if (/^(?:what (?:does .* (?:suggest|mean)|are (?:the )?(?:risks|implications))|which factors|how should)\b/i.test(text)) return 'analysis';
  return 'question';
}

export function requestedLanguage(text) {
  if (!explicitLanguage.test(text) && !/\b(?:in|into) (?:simple\s+)?(?:Tamil|Tanglish|English)\b/i.test(text)) return null;
  if (/\bTanglish\b/i.test(text)) return 'Tanglish';
  if (/\bTamil\b|தமிழில்/iu.test(text)) return 'Tamil';
  if (/\bEnglish\b|ஆங்கிலத்தில்/iu.test(text)) return 'English';
  return null;
}

export function completeTamilTranslation(text) {
  const body = String(text || '').replace(/\[\[FACT_[A-Z]+\]\]/g, ' ');
  const prose = body.split(/\r?\n/).filter(line => line.trim() && !/^\s*\|/.test(line) && !/^\s*(?:Source|ஆதாரம்)\s*:/iu.test(line));
  let tamil = 0;
  let latin = 0;
  for (const line of prose) {
    const ta = (line.match(/\p{Script=Tamil}/gu) || []).length;
    const en = (line.match(/\p{Script=Latin}/gu) || []).length;
    tamil += ta;
    latin += en;
    if (en >= 18 && ta === 0) return false;
  }
  return tamil >= 20 && tamil / Math.max(1, tamil + latin) >= 0.28;
}

// Replace figures, dates, and citations with opaque tokens before asking the
// model to rewrite a verified answer. Restore the originals only if every
// token comes back exactly once and no extra figures were introduced.
export function protectAnswer(text, { preserveEntities = false } = {}) {
  const source = text.replace(/^(\s*)\d+[.)]\s+/gm, '$1- ');
  const originals = [];
  const token = index => `[[FACT_${String(index).replace(/\d/g, digit => 'ABCDEFGHIJ'[Number(digit)])}]]`;
  const pattern = /\[Page \d+\]|(?:(?:[$₹€£¥]|INR|USD|EUR|GBP)\s*)?[+−-]?\p{Nd}+(?:[.,:/–-]\p{Nd}+)*(?:\s?%)?/gu;
  const properName = /(?<![\p{L}\p{N}_])([\p{Lu}][\p{L}\p{M}]+(?:\s+[\p{Lu}][\p{L}\p{M}]+){0,2})(?=\s*:\s*(?:\*\*)?[+\-]?\p{Nd})/gu;
  const entityMasked = preserveEntities ? source.replace(properName, value => {
    const marker = token(originals.length);
    originals.push([marker, value]);
    return marker;
  }) : source;
  const masked = entityMasked.replace(pattern, value => {
    const marker = token(originals.length);
    originals.push([marker, value]);
    return marker;
  });
  originals.sort((a, b) => masked.indexOf(a[0]) - masked.indexOf(b[0]));
  return {
    masked,
    restore(response) {
      const markers = response.match(/\[\[FACT_[A-Z]+\]\]/g) || [];
      if (markers.length !== originals.length || /\p{Nd}/u.test(response)) return null;
      if (originals.some(([marker], index) => markers[index] !== marker)) return null;
      const values = new Map(originals);
      return response.replace(/\[\[FACT_[A-Z]+\]\]/g, marker => values.get(marker));
    }
  };
}

export function contextQuery(question, history) {
  const prior = history.findLast(message => message.role === 'user' && !['social', 'rewrite', 'follow-up'].includes(conversationIntent(message.text)));
  const answer = history.findLast(message => message.role === 'assistant');
  return [question, prior?.text, answer?.text]
    .filter(Boolean).join(' ').replace(/\[Page \d+\]/gi, '').slice(0, 1800);
}

export const isProjectRanking = question => /\b(?:who|which (?:person|manager|owner))\b.*\b(?:most|highest number of)\s+projects?\b/i.test(question);

export function recentEntity(conversationContext) {
  const legacy = conversationContext?.columns?.[0];
  const column = conversationContext?.entityColumn ||
    (/^(?:pm|(?:project )?manager(?: name)?|project lead|owner|responsible person|assigned to)$/i.test(legacy?.trim()) ? legacy : null);
  const matches = conversationContext?.filters?.filter(filter => filter?.operator === '=' && filter.column === column) || [];
  return matches.length === 1 ? matches[0] : undefined;
}
