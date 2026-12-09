import { isBlank, parseNumeric, analyzeDataset } from './analytics.js';
import {normalizeCalendarDate} from './date-normalization.js';
import {classifyColumns} from './column-semantics.js';

const normalize=value=>String(value??'').toLocaleLowerCase().replace(/[^\p{L}\p{N}%]+/gu,' ').trim().replace(/\s+/g,' ');
const contains=(text,label)=>` ${normalize(text)} `.includes(` ${normalize(label)} `);
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const format=value=>value==null?'not available':new Intl.NumberFormat('en',{maximumFractionDigits:10}).format(value);
const clarify=message=>({answer:`Please specify ${message}`,clarification:true,source:'local-spreadsheet',references:[]});
const letter=index=>{let result='';for(let n=index+1;n;n=Math.floor((n-1)/26))result=String.fromCharCode(65+(n-1)%26)+result;return result;};
const orderIdColumns=sheet=>sheet.columns.filter(column=>normalize(column)==='order id');
const orderCount=/\b(?:(?:how many|number of|count(?: of)?|total)\s+(?:(?:unique|distinct)\s+)?orders?|order count)\b/i;
const lookupIntent=/\border[\s_-]*id\s*(?:(?:equals?|is)\s+|[=:]\s*|["']|[\p{L}\p{N}])/iu;
const operations=new Set(['sheets','columns','orders','distinct','duplicates','missing','count','row-percentage','average','max','min','sum','trend','summary','lookup','list']);
export function validateSpreadsheetOperation(sheet,operation){
  if(!sheet||!Array.isArray(sheet.columns)||!operations.has(operation.operation))return {valid:false,reason:'unsupported operation'};
  const filters=operation.filters||[];if(!Array.isArray(filters)||filters.length>12)return {valid:false,reason:'too many filters'};
  const roles=classifyColumns(sheet);
  for(const filter of filters){
    if(!filter||!sheet.columns.includes(filter.column)||!['=','!=','contains','>','<','>=','<=','between'].includes(filter.operator)||typeof filter.value!=='string'||filter.value.length>100)return {valid:false,reason:'invalid filter'};
    const values=sheet.rows.map(row=>row[filter.column]).filter(value=>!isBlank(value));
    const numericColumn=values.length>0&&values.filter(value=>parseNumeric(value)!==null).length/values.length>=.8;
    if(filter.operator==='between'&&(!normalizeCalendarDate(filter.value)||!normalizeCalendarDate(filter.end)||normalizeCalendarDate(filter.value)>normalizeCalendarDate(filter.end)))return {valid:false,reason:'invalid date range'};
    const role=roles[filter.column]?.role;
    if(['>','<','>=','<='].includes(filter.operator)&&!(role==='date'?normalizeCalendarDate(filter.value):numericColumn&&parseNumeric(filter.value)!==null))return {valid:false,reason:'filter value does not match the column type'};
    if(filter.operator==='between'&&role!=='date')return {valid:false,reason:'date ranges require a date column'};
    if(role==='date'&&['=','!='].includes(filter.operator)&&!normalizeCalendarDate(filter.value))return {valid:false,reason:'date filter needs a recognized calendar date'};
  }
  for(const column of [...(operation.columns||[]),...(operation.sort?[operation.sort.column]:[]),...(operation.group?[operation.group]:[])])if(!sheet.columns.includes(column))return {valid:false,reason:'unknown worksheet column'};
  if(operation.sort&&(!['asc','desc'].includes(operation.sort.direction)||!['string','number','date'].includes(operation.sort.type||'string')))return {valid:false,reason:'invalid sort operation'};
  return {valid:true};
}
const columnMentioned=(question,column)=>{const q=` ${normalize(question)} `,name=normalize(column);return contains(question,column)||q.includes(` ${name}s `)||name.endsWith('s')&&q.includes(` ${name.slice(0,-1)} `);};

export function resolveWorksheetScope(sheets,question,selectedSheet=null) {
  if(selectedSheet!=null&&(typeof selectedSheet!=='string'||!sheets.some(sheet=>sheet.name===selectedSheet)))return clarify('an existing selected worksheet. The selection is stale or invalid.');
  const workbookWide=/\b(?:all (?:work)?sheets|(?:entire|whole|full) workbook|workbook-wide)\b|\b(?:in|across|throughout|for)\s+(?:the\s+|this\s+)?workbook\b|\b(?:summari[sz]e|summary|overview)\s+(?:of\s+)?(?:the\s+|this\s+)?workbook\b/i.test(question);
  if(workbookWide)return {sheetNames:sheets.map(sheet=>sheet.name),workbookWide:true};
  if(/\b(?:this|current|selected)\s+(?:work)?sheet\b/i.test(question))return selectedSheet?{sheetNames:[selectedSheet]}:clarify('the current worksheet using the worksheet selector. No worksheet has been assumed.');
  let named=sheets.filter(sheet=>contains(question,sheet.name));
  named=named.filter(sheet=>!named.some(other=>other!==sheet&&normalize(other.name).includes(normalize(sheet.name))));
  if(named.length>1&&!/\b(compare|comparison|versus|vs|across)\b/i.test(question)){
    if(selectedSheet&&named.some(sheet=>sheet.name===selectedSheet))return {sheetNames:[selectedSheet]};
    return clarify('one worksheet, or ask explicitly to compare the named worksheets.');
  }
  if(named.length)return {sheetNames:named.map(sheet=>sheet.name)};
  if(selectedSheet)return {sheetNames:[selectedSheet]};
  if(sheets.length===1)return {sheetNames:[sheets[0].name]};
  return clarify(`the worksheet (${sheets.map(sheet=>sheet.name).join(', ')}). No worksheet has been assumed.`);
}

export function planSpreadsheetQuestion(sheets,question,{selectedSheet=null,context=null}={}) {
  const q=String(question).trim();
  if (/\b(?:what (?:percent(?:age)?)|percent(?:age)?)\s+of\s+(?:rows|records)\b/i.test(q) && /\bwhere\b/i.test(q)) {
    const scope = resolveWorksheetScope(sheets, q, selectedSheet);
    if (scope.answer) return scope;
    if (scope.sheetNames.length !== 1 || /\bby\b/i.test(q)) return clarify('one worksheet and a row filter for the percentage.');
    return { operation: 'row-percentage', question: q, ...scope };
  }
  const requestedAggregations=[['sum',/\b(sum|total|combined)\b/i],['average',/\b(average|avg|mean)\b/i],['max',/\b(highest|maximum|max|largest)\b/i],['min',/\b(lowest|minimum|min|smallest)\b/i]].filter(([,pattern])=>pattern.test(q)).map(([operation])=>operation);
  const minmax=requestedAggregations.length===2&&requestedAggregations.includes('min')&&requestedAggregations.includes('max');
  if(requestedAggregations.length>1&&!minmax)return clarify('one calculation per question (sum, average, minimum or maximum), or minimum and maximum together.');
  if(/\b(percent(?:age)?|ratio|median|difference|growth|weighted)\b|\bnet total\b/i.test(q))return clarify('the exact calculation and its columns. Ratios, changes and compound expressions are not inferred; ask for each supported aggregate separately.');
  let operation=minmax?'minmax':/\b(how many|number of|count(?: of)?)\s+(?:work)?sheets?\b/i.test(q)?'sheets':/\b(how many|number of|list|which)\b.*\b(columns?|fields?)\b/i.test(q)?'columns':orderCount.test(q)?'orders':/\b(unique|distinct)\b/i.test(q)?'distinct':
    /\b(duplicate|duplicated)\b/i.test(q)?'duplicates':/\b(missing|null|blank|empty)\b/i.test(q)&&!/(where|with|only).*\b(missing|null|blank|empty)\b/i.test(q)?'missing':
    /\b(how many|number of|count(?: of)?|total)\b.*\b(rows?|records?)\b|\b(row|record) count\b/i.test(q)?'count':
    /\b(average|avg|mean)\b/i.test(q)?'average':/\b(highest|maximum|max|largest|most)\b/i.test(q)?'max':/\b(lowest|minimum|min|smallest|least)\b/i.test(q)?'min':
    /\b(sum|total|combined)\b/i.test(q)?'sum':/\b(trend|monthly|over time|growth)\b/i.test(q)?'trend':lookupIntent.test(q)?'lookup':/\b(summary|summarize|summarise|overview|key metrics)\b/i.test(q)?'summary':/\b(list|show|which|find|display)\b/i.test(q)?'list':null;
  if(!operation&&/\b(number|count)\b.*\b(projects?|items?|records?|rows?)\b/i.test(q))operation='count';
  if(/\b(recommend|recommendations|interpret|explain|insights|comprehensive|full analysis)\b/i.test(q)&&!operation)return null;
  if(!operation&&/\b(projects?|orders?|customers?|records?|items?)\b/i.test(q)&&/\b(with|where|whose|have|has|in|at|over|under|above|below|greater|less)\b/i.test(q)&&sheets.some(sheet=>sheet.columns.some(column=>columnMentioned(q,column))||/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/.test(q)))operation='list';
  if(!operation&&/\b(how many|count)\b/i.test(q))operation='count';
  if(!operation)return null;
  if(operation==='sheets')return {answer:`There are ${sheets.length} worksheets: ${sheets.map(s=>s.name).join(', ')}.`,source:'local-spreadsheet',references:[]};
  const explicitScope=resolveWorksheetScope(sheets,q,selectedSheet);
  const namesAnotherSheet=sheets.some(sheet=>sheet.name!==context?.worksheet&&contains(q,sheet.name));
  const contextual=Boolean(context&&Array.isArray(context.filters)&&sheets.some(sheet=>sheet.name===context.worksheet)&&
    !namesAnotherSheet&&!explicitScope.workbookWide&&!/\b(?:this|current|selected)\s+(?:work)?sheet\b/i.test(q)&&
    /\b(they|them|their|those|these|there|this|that|same|matching ones)\b/i.test(q));
  const scope=contextual?{sheetNames:[context.worksheet]}:explicitScope;
  if(scope.answer)return scope;
  const sortMatch=q.match(/\b(?:sort(?:ed)? by|order by)\s+(.+?)(?:\s+(ascending|descending|asc|desc))?\s*$/i);
  const sortColumn=sortMatch&&sheets.find(sheet=>scope.sheetNames.includes(sheet.name))?.columns.find(column=>normalize(column)===normalize(sortMatch[1].replace(/\s+(ascending|descending|asc|desc)$/i,'')));
  const sortSheet=sheets.find(sheet=>scope.sheetNames.includes(sheet.name));
  const sortType=sortColumn?(classifyColumns(sortSheet)[sortColumn]?.role==='date'?'date':sortSheet.rows.filter(row=>!isBlank(row[sortColumn])).length&&sortSheet.rows.filter(row=>!isBlank(row[sortColumn])&&parseNumeric(row[sortColumn])!==null).length/sortSheet.rows.filter(row=>!isBlank(row[sortColumn])).length>=.8?'number':'string'):null;
  return {operation,question:q,...scope,...(sortColumn?{sort:{column:sortColumn,direction:/desc/i.test(sortMatch[2]||'')?'desc':'asc',type:sortType}}:{}),...(contextual?{filters:context.filters,contextual:true}:{}),...(contextual&&Array.isArray(context.columns)?{contextColumns:context.columns}:{})};
}

function ranges(values){
  const runs=[];for(const value of values){const previous=runs.at(-1);if(previous&&previous[1]+1===value)previous[1]=value;else runs.push([value,value]);}
  return {ranges:runs.slice(0,12),omittedRanges:Math.max(0,runs.length-12)};
}
function source(sheet,indices,columns){
  const refs=indices.map(index=>sheet.sourceRows?.[index]??index+1);
  return {worksheet:sheet.name,columns:columns.map(name=>({name,letter:letter(sheet.columns.indexOf(name))})),rowKind:sheet.sourceRows?'excel':'normalized',matchedRows:indices.length,...ranges(refs)};
}
function referenceText(reference){
  const columns=reference.columns?.map(c=>`${c.letter} (${c.name})`).join(', ')||'all columns';
  const rows=reference.ranges?.map(([a,b])=>a===b?String(a):`${a}–${b}`).join(', ')||'none';
  return `Source: worksheet "${reference.worksheet}"; ${columns}; ${reference.rowKind==='excel'?'Excel':'normalized data'} rows ${rows}${reference.omittedRanges?` (+${reference.omittedRanges} further ranges)`:''}; ${reference.matchedRows} matching records.`;
}

function filterRows(sheet,question,inherited=[]){
  const q=question.replace(/[?!.]+$/,'');const conditions=[];
  for(const condition of inherited){if(!condition||!sheet.columns.includes(condition.column)||!['=','!=','contains','>','<','>=','<=','between'].includes(condition.operator)||typeof condition.value!=='string')return {error:clarify('a valid prior filter context; please repeat the filter.')};conditions.push({...condition,inherited:true});}
  const noCurrent=()=>!conditions.some(condition=>!condition.inherited);
  if(/\b(last|previous|recent|top|bottom|before|after|excluding|without|deduplicat|unique rows)\b/i.test(q))return {error:clarify('an explicit column comparison and value. Relative periods, ranking and deduplication rules are not assumed.')};
  if(/\bexcept\b|\bexcluding\b/i.test(q))return {error:clarify('an explicit exclusion rule for the filter.')};
  for(const [group,clause] of q.split(/\s+or\s+/i).entries())for(const column of sheet.columns){
    const expression=new RegExp(`${escape(column)}\\s*(>=|<=|!=|=|>|<|equals?|is|contains)\\s*(.+?)(?=\\s+and\\s+(?:${sheet.columns.map(escape).join('|')})\\s*(?:>=|<=|!=|=|>|<|equals?|is|contains)|$)`,'ig');
    for(const match of clause.matchAll(expression)){
      let value=match[2].trim().replace(/^['"]|['"]$/g,'');if(normalizeCalendarDate(value))value=normalizeCalendarDate(value);
      const operator=match[1].toLowerCase();conditions.push({column,operator:['is','equals','equal'].includes(operator)?'=':operator,value,group});
    }
  }
  const dateToken='(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[-/]\\d{1,2}[-/]\\d{2,4}|\\d{1,2}\\s+[A-Za-z]+\\s+\\d{4}|[A-Za-z]+\\s+\\d{1,2},?\\s+\\d{4})';
  const between=q.match(new RegExp(`(${sheet.columns.map(escape).join('|')})\\s+between\\s+(${dateToken})\\s+and\\s+(${dateToken})`,'i'));
  if(between){const start=normalizeCalendarDate(between[2]),end=normalizeCalendarDate(between[3]);if(!start||!end||start>end)return {error:clarify('a valid ascending date range.')};const column=sheet.columns.find(c=>c.toLowerCase()===between[1].toLowerCase());conditions.push({column,operator:'between',value:start,end});}
  if(noCurrent()){
    const normalizedColumns=sheet.columns.map(column=>({column,key:normalize(column)}));
    const dateValue=q.match(/\b(?:\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]+\s+\d{4}|[A-Za-z]+\s+\d{1,2},?\s+\d{4}|\d{4}-\d{1,2}-\d{1,2})\b/);
    if(dateValue){const target=normalizeCalendarDate(dateValue[0]);const column=normalizedColumns.filter(({column,key})=>/date|dated|lead/.test(key)&&(/lead/.test(key)?/lead/.test(normalize(q)):true)).sort((a,b)=>b.key.length-a.key.length)[0]?.column;if(column&&target)conditions.push({column,operator:'=',value:target});}
    const cmp=q.match(/\b(?:greater than|more than|above|over|less than|below|under)\s+([+-]?[\d,.]+)\b/i)||q.match(/\b(?:revision|stage|quantity|amount|value)\s*(>=|<=|>|<|=|equals?\s+)\s*([+-]?[\d,.]+)/i);
    if(cmp){const value=cmp[2]||cmp[1],column=normalizedColumns.find(({key})=>new RegExp(`\\b${key}\\b`,'i').test(q))?.column||normalizedColumns.find(({key})=>/revision|stage/.test(key))?.column;if(column&&parseNumeric(value)!==null)conditions.push({column,operator:cmp[1]?.match(/^(>|<|>=|<=|=)/)?.[1]||(/greater|more|above|over/i.test(cmp[0])?'>':'<'),value:String(parseNumeric(value))});}
    if(noCurrent()){
      for(const {column} of normalizedColumns){const escaped=escape(column);const m=q.match(new RegExp(`\\b(?:where|with|only|whose|that has|that have)\\s+${escaped}\\s*(?:(?:is|equals?|=)\\s*)?([^,;?]+?)(?=\\s+(?:and|or)\\s+|$)`,'i'));if(m){const value=m[1].trim().replace(/[?.!]+$/,'');if(value&&!/^(greater|less|between|contains|near|approximately|around)\b/i.test(value)){conditions.push({column,operator:'=',value:normalizeCalendarDate(value)||value});break;}}}
      const aliasMatch=q.match(/\b(?:in|at)\s+(?:stage|status|revision)\s+(\d+(?:\.\d+)?)\b/i);if(aliasMatch){const column=normalizedColumns.find(({key})=>key.includes('stage')||key.includes('revision'))?.column;if(column)conditions.push({column,operator:'=',value:aliasMatch[1]});}
    }
  }
  if(/\b(where|with|only|between)\b/i.test(q)&&noCurrent())return {error:clarify('which column and value to filter, such as Lead date = 2026-09-16.')};
  const tail=q.match(/\bfor\s+["']?([^"']+)["']?$/i);
  if(noCurrent()&&tail&&!sheet.columns.some(c=>normalize(c).endsWith(normalize(tail[0])))){
    const wanted=tail[1].trim();
    const possible=sheet.columns.filter(c=>sheet.rows.some(row=>String(row[c]??'').toLowerCase()===wanted.toLowerCase()));
    if(possible.length===1)conditions.push({column:possible[0],operator:'=',value:wanted});
    else if(possible.length>1)return {error:clarify(`which column should equal "${wanted}" (${possible.join(', ')}).`)};
    else if(!/\ball\b/i.test(wanted))return {error:clarify(`a filter column and exact value for "${wanted}".`)};
  }
  for(const condition of conditions)if(['>','<','>=','<='].includes(condition.operator)&&parseNumeric(condition.value)===null&&!/^\d{4}-\d\d-\d\d$/.test(condition.value))return {error:clarify('a numeric threshold or an ISO date (YYYY-MM-DD).')};
  const indices=[];
  const matches=({column,operator,value,end},row)=>{
    const cell=row[column],raw=String(cell??'').trim(),target=value.trim();
    if(operator==='between'){const normalized=normalizeCalendarDate(cell);return normalized!==null&&normalized>=target&&normalized<=end;}
    if(/^(?:not )?(blank|missing|null|empty)$/i.test(target)){const invert=operator==='!='!==/^not /i.test(target);return invert?!isBlank(cell):isBlank(cell);}
    if(operator==='contains')return raw.toLowerCase().includes(target.toLowerCase());
    if(['>','<','>=','<='].includes(operator)){
      if(isBlank(cell))return false;
      const date=normalizeCalendarDate(target)!==null,a=date?normalizeCalendarDate(cell):parseNumeric(cell),b=date?normalizeCalendarDate(target):parseNumeric(target);
      if(a===null)return false;return operator==='>'?a>b:operator==='<'?a<b:operator==='>='?a>=b:a<=b;
    }
    const dateTarget=normalizeCalendarDate(target),dateCell=normalizeCalendarDate(cell);const equal=dateTarget?dateCell===dateTarget:raw.toLowerCase()===target.toLowerCase();return operator==='!='?!equal:equal;
  };
  const matchesGroups=(list,row)=>!list.length||[...new Set(list.map(condition=>condition.group??0))].some(group=>list.filter(condition=>(condition.group??0)===group).every(condition=>matches(condition,row)));
  sheet.rows.forEach((row,index)=>{const prior=conditions.filter(condition=>condition.inherited),current=conditions.filter(condition=>!condition.inherited);if(matchesGroups(prior,row)&&matchesGroups(current,row))indices.push(index);});
  return {indices,conditions};
}

export function answerSheetQuestion(sheet,plan){
  const {operation}=plan;
  // Resolve scope before interpreting filters: a worksheet suffix is not a cell value.
  const question=plan.question.replace(/[?!.]+$/,'').replace(new RegExp(`\\s+(?:in|from|on|for)\\s+(?:the\\s+)?["']?${escape(sheet.name.trim())}["']?(?:\\s+(?:worksheet|sheet))?$`,'i'),'');
  const q=question.split(/\bwhere\b|\bwith\b|\bonly\b/i)[0];
  if(operation==='minmax'){
    const results=['min','max'].map(operation=>answerSheetQuestion(sheet,{...plan,operation}));
    const error=results.find(result=>result.clarification);if(error)return error;
    return {answer:results.map(result=>result.answer).join('\n\n'),source:'local-spreadsheet',references:results[0].references,
      calculation:{operation,worksheet:sheet.name,min:results[0].calculation,max:results[1].calculation}};
  }
  if(operation==='lookup'){
    const columns=orderIdColumns(sheet);
    if(columns.length!==1)return clarify(`one verified Order ID column in "${sheet.name}".`);
    const match=question.match(new RegExp(`${escape(columns[0])}\\s*(?:(?:equals?|is)\\s+|[=:]\\s*)?(?:"([^"]+)"|'([^']+)'|([^\\s"']+))$`,'i'));
    if(!match)return clarify('one exact Order ID, for example Order ID = "ORD-1001", and a worksheet.');
    const value=match[1]??match[2]??match[3];
    const indices=[];sheet.rows.forEach((row,index)=>{if(!isBlank(row[columns[0]])&&String(row[columns[0]]).trim()===value)indices.push(index);});
    const reference=source(sheet,indices,sheet.columns);
    const rows=indices.slice(0,30).map(index=>({row:sheet.sourceRows?.[index]??index+1,values:sheet.rows[index]}));
    const answer=indices.length?`${indices.length} matching records for ${columns[0]} "${value}" in ${sheet.name}:\n${rows.map(row=>`${reference.rowKind==='excel'?'Excel':'Normalized data'} row ${row.row}: ${sheet.columns.map(column=>`${column}: ${String(row.values[column]??'(blank)')}`).join('; ')}`).join('\n')}${indices.length>rows.length?`\nShowing ${rows.length} of ${indices.length} matches; all stored rows were searched.`:''}`:`No records match ${columns[0]} "${value}" in ${sheet.name}. All ${sheet.rows.length} stored rows were searched.`;
    return {answer:`${answer}\n\n${referenceText(reference)}`,source:'local-spreadsheet',references:[reference],calculation:{operation,worksheet:sheet.name,column:columns[0],lookupValue:value,matchedRows:indices.length,rows}};
  }
  let {indices,conditions,error}=filterRows(sheet,question,plan.filters||[]);if(error)return error;
  if(plan.sort){const valid=validateSpreadsheetOperation(sheet,{...plan,filters:conditions});if(!valid.valid)return clarify(`a valid sorting column (${valid.reason}).`);indices=indices.slice().sort((a,b)=>{const left=sheet.rows[a][plan.sort.column],right=sheet.rows[b][plan.sort.column];let cmp;if(plan.sort.type==='date')cmp=(normalizeCalendarDate(left)||'').localeCompare(normalizeCalendarDate(right)||'');else{const x=parseNumeric(left),y=parseNumeric(right);cmp=x!==null&&y!==null?x-y:String(left??'').localeCompare(String(right??''),undefined,{numeric:true,sensitivity:'base'});}return cmp*(plan.sort.direction==='desc'?-1:1);});}
  const validation=validateSpreadsheetOperation(sheet,{...plan,filters:conditions});if(!validation.valid)return clarify(`a valid spreadsheet operation (${validation.reason}).`);
  const selected=indices.map(index=>sheet.rows[index]);
  const groupQuestion=question.replace(/\b(?:sort(?:ed)? by|order by)\s+.+$/i,'');
  const byClause=groupQuestion.match(/\bby\s+(.+?)(?=\s+where\s+|$)/i);
  const groupedColumn=plan.group || (byClause?sheet.columns.find(c=>normalize(byClause[1])===normalize(c)) || sheet.columns.find(c=>columnMentioned(byClause[1],c)):null);
  if(byClause&&!groupedColumn&&!/\bmonth\b/i.test(byClause[1]))return clarify('an exact grouping column using "by Column".');
  const stats=sheet.analytics||analyzeDataset(sheet);
  const numeric=sheet.columns.filter(column=>{const values=sheet.rows.map(row=>row[column]).filter(value=>!isBlank(value));return values.length>0&&values.filter(value=>parseNumeric(value)!==null).length/values.length>=.8;});
  const roles=classifyColumns(sheet);
  const requestedColumns=sheet.columns.filter(column=>columnMentioned(question,column));
  if(!requestedColumns.length&&plan.contextual&&plan.contextColumns?.every(column=>sheet.columns.includes(column)))requestedColumns.push(...plan.contextColumns);
  let metricCandidates=numeric.filter(c=>columnMentioned(q,c));
  metricCandidates=metricCandidates.filter(c=>!metricCandidates.some(other=>other!==c&&normalize(other).includes(normalize(c))));
  const quotedMetric=q.match(/\bcolumn\s+"([^"]+)"/i)?.[1];
  const metric=quotedMetric?numeric.find(column=>column===quotedMetric):metricCandidates.length===1?metricCandidates[0]:null;
  const exactMetricNeeded=['sum','average','min','max','trend'].includes(operation);
  if(exactMetricNeeded&&!metric)return clarify(`the numeric column in "${sheet.name}" (${numeric.join(', ')||'no numeric column was detected'}). No metric has been assumed.`);
  const reference=source(sheet,indices,[...new Set([...(metric?[metric]:[]),...conditions.map(c=>c.column)])]);
  let answer,calculation={operation,worksheet:sheet.name,matchedRows:indices.length,filters:conditions};
  if(operation==='columns')answer=`There are ${sheet.columns.length} columns in ${sheet.name}: ${sheet.columns.join(', ')}.`;
  else if(operation==='list'){
    let columns=requestedColumns;
    const nameColumns=sheet.columns.filter(column=>roles[column]?.role==='name').slice(0,1);
    if(nameColumns.length&&/\bprojects?\b/i.test(question)&&!columns.some(column=>roles[column]?.role==='name'))columns=[...nameColumns,...columns];
    if(!columns.length)columns=nameColumns;
    if(!columns.length)columns=sheet.columns.slice(0,Math.min(5,sheet.columns.length));
    const display=selected.slice(0,100).map((row,i)=>({excelRow:sheet.sourceRows?.[indices[i]]??indices[i]+1,...Object.fromEntries(columns.map(column=>[column,row[column]??'']))}));
    calculation={...calculation,columns,rows:display};reference.columns=columns.map(name=>({name,letter:letter(sheet.columns.indexOf(name))}));
    answer=display.length?`${indices.length} matching record${indices.length===1?'':'s'} in ${sheet.name}:\n${display.map(row=>`Excel row ${row.excelRow}: ${columns.map(column=>`${column}: ${String(row[column]??'(blank)')}`).join('; ')}`).join('\n')}${indices.length>display.length?`\nShowing ${display.length} of ${indices.length} rows.`:''}`:`No matching records were found in ${sheet.name}.`;
  }
  else if(operation==='distinct'){
    const columns=sheet.columns.filter(c=>columnMentioned(q,c));if(columns.length!==1)return clarify('the column whose distinct values should be counted.');
    const value=new Set(selected.map(row=>row[columns[0]]).filter(v=>!isBlank(v)).map(String)).size;calculation={...calculation,column:columns[0],value};answer=`There are ${value} distinct nonblank values in ${columns[0]} in ${sheet.name}.`;
  }
  else if(operation==='orders'){
    const columns=orderIdColumns(sheet);
    if(columns.length!==1)return clarify(`one verified Order ID column in "${sheet.name}" to count orders. There are ${indices.length} data rows; the number of orders cannot be verified from row count alone.`);
    const column=columns[0],distinct=/\b(unique|distinct)\b/i.test(q);
    const count=rows=>{const ids=rows.map(row=>row[column]).filter(value=>!isBlank(value)).map(value=>String(value).trim());return {totalRows:rows.length,nonemptyOrderIds:ids.length,distinctOrders:new Set(ids).size,missingOrderIds:rows.length-ids.length,duplicateOrderIds:ids.length-new Set(ids).size};};
    const counts=count(selected),value=distinct?counts.distinctOrders:counts.nonemptyOrderIds;
    reference.columns.push({name:column,letter:letter(sheet.columns.indexOf(column))});
    calculation={...calculation,column,value,...counts};
    answer=`There are ${value} ${distinct?'distinct orders':'nonempty Order IDs'} in ${sheet.name}: ${counts.totalRows} total data rows, ${counts.distinctOrders} distinct orders, ${counts.duplicateOrderIds} repeated Order IDs, and ${counts.missingOrderIds} rows without an Order ID.`;
    if(!counts.duplicateOrderIds&&!counts.missingOrderIds)answer+=` Each row has a unique Order ID: ${value} orders.`;
    if(groupedColumn){
      const groups=new Map();for(const row of selected){const key=isBlank(row[groupedColumn])?'(blank)':String(row[groupedColumn]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
      const data=[...groups].map(([name,rows])=>{const counts=count(rows);return {name,value:distinct?counts.distinctOrders:counts.nonemptyOrderIds,...counts};});
      calculation={...calculation,groupColumn:groupedColumn,data};
      answer+=` Counts by ${groupedColumn}: ${data.slice(0,30).map(group=>`${group.name}: ${group.value} (${group.distinctOrders} distinct orders, ${group.totalRows} rows)`).join('; ')}.${data.length>30?` Showing 30 of ${data.length} groups.`:''}`;
      reference.columns.push({name:groupedColumn,letter:letter(sheet.columns.indexOf(groupedColumn))});
    }
  }
  else if (operation === 'row-percentage') {
    if (!conditions.length) return clarify('a supported row filter for the percentage.');
    const totalRows = sheet.rows.length;
    const value = totalRows ? 100 * indices.length / totalRows : null;
    calculation = { ...calculation, totalRows, value, unit: '%' };
    answer = totalRows
      ? `${format(value)}% of all rows in ${sheet.name} match the filter (${indices.length} of ${totalRows}).`
      : `There are no data rows in ${sheet.name}, so the percentage is undefined.`;
  }
  else if(operation==='count'){
    if(groupedColumn){const groups=new Map();for(const row of selected){const key=isBlank(row[groupedColumn])?'(blank)':String(row[groupedColumn]);groups.set(key,(groups.get(key)||0)+1);}const data=[...groups].map(([name,value])=>({name,value}));calculation={...calculation,groupColumn:groupedColumn,data};reference.columns.push({name:groupedColumn,letter:letter(sheet.columns.indexOf(groupedColumn))});answer=`Record counts by ${groupedColumn} in ${sheet.name}: ${data.slice(0,30).map(g=>`${g.name}: ${g.value}`).join('; ')}.${data.length>30?` Showing 30 of ${data.length} groups; narrow the filter for others.`:''}`;}
    else answer=`There are ${indices.length} data rows in ${sheet.name}.`;
  }
  else if(operation==='duplicates'||operation==='missing'){
    const filtered=analyzeDataset({...sheet,rows:selected,analytics:undefined});const value=operation==='duplicates'?filtered.duplicateRows:filtered.missingValues;
    answer=`There are ${value} ${operation==='duplicates'?'duplicate rows beyond their first occurrence':'missing cells'} in ${sheet.name}.`;calculation.value=value;
  }else if(operation==='summary'){
    const filtered=conditions.length?analyzeDataset({...sheet,rows:selected,analytics:undefined}):stats;
    const metrics=numeric.filter(column=>roles[column]?.eligibleAggregate);
    answer=`${sheet.name} has ${indices.length} rows and ${sheet.columns.length} columns. ${metrics.slice(0,5).map(c=>`${c}: total ${format(filtered.columnStats[c].sum)}, average ${format(filtered.columnStats[c].average)}`).join('; ')||'No suitable numeric business metrics were detected for automatic totals or averages.'}`;
  }else{
    const currencies=new Set(selected.map(row=>String(row[metric]??'').match(/[$€£₹]/)?.[0]).filter(Boolean));
    if(currencies.size>1)return clarify(`a single currency or an explicit conversion rule: "${metric}" contains mixed currency symbols.`);
    const values=selected.map(row=>parseNumeric(row[metric])).filter(v=>v!==null);
    const sum=values.reduce((n,v)=>n+v,0);
    const by=byClause;
    const group=groupedColumn;
    if(by&&!group&&operation!=='trend'&&!/\bmonth\b/i.test(by[1]))return clarify('the grouping column using "by Column".');
    if(operation==='trend'||by&&/\bmonth\b/i.test(by[1])){
      const dates=stats.types.date,mentioned=dates.filter(c=>contains(question,c));const date=mentioned.length===1?mentioned[0]:dates.length===1?dates[0]:null;
      if(!date)return clarify('one ISO date column for the monthly trend.');
      const periods=new Map();let omitted=0;
      for(const row of selected){const n=parseNumeric(row[metric]),d=normalizeCalendarDate(row[date]);if(n===null||!d){omitted++;continue;}const month=d.slice(0,7),state=periods.get(month)||{sum:0,count:0,min:Infinity,max:-Infinity};state.sum+=n;state.count++;state.min=Math.min(state.min,n);state.max=Math.max(state.max,n);periods.set(month,state);}
      const aggregation=operation==='trend'?'sum':operation;
      const data=[...periods].sort(([a],[b])=>a.localeCompare(b)).map(([period,state])=>({period,value:aggregation==='average'?state.sum/state.count:aggregation==='min'?state.min:aggregation==='max'?state.max:state.sum}));
      reference.columns.push({name:date,letter:letter(sheet.columns.indexOf(date))});
      calculation={...calculation,column:metric,dateColumn:date,aggregation,data,excludedRows:omitted};
      answer=`Monthly ${metric} (${aggregation}) in ${sheet.name}: ${data.slice(0,48).map(item=>`${item.period}: ${format(item.value)}`).join('; ')||'no valid date/numeric pairs'}.${data.length>48?` Showing the first 48 of ${data.length} months.`:''} ${omitted} rows lacked a usable date/numeric value.`;
    }else if(group){
      const groups=new Map();for(const row of selected){const key=isBlank(row[group])?'(blank)':String(row[group]);const state=groups.get(key)||{sum:0,count:0,min:Infinity,max:-Infinity};const n=parseNumeric(row[metric]);if(n!==null){state.sum+=n;state.count++;state.min=Math.min(state.min,n);state.max=Math.max(state.max,n);}groups.set(key,state);}
      const data=[...groups].map(([name,g])=>({name,value:!g.count?null:operation==='average'?g.sum/g.count:operation==='min'?g.min:operation==='max'?g.max:g.sum,numericCount:g.count}));
      calculation={...calculation,column:metric,groupColumn:group,data};answer=`${operation} ${metric} by ${group} in ${sheet.name}: ${data.slice(0,30).map(g=>`${g.name}: ${format(g.value)} (${g.numericCount} numeric values)`).join('; ')}.${data.length>30?` Showing 30 of ${data.length} groups; narrow the filter for others.`:''}`;
    }else{
      const value=!values.length?null:operation==='sum'?sum:operation==='average'?sum/values.length:operation==='min'?values.reduce((a,b)=>Math.min(a,b),Infinity):values.reduce((a,b)=>Math.max(a,b),-Infinity);
      calculation={...calculation,column:metric,value,numericCount:values.length,excludedRows:indices.length-values.length};
      answer=`The ${operation==='average'?'average':operation==='min'?'lowest':operation==='max'?'highest':'total'} ${metric} is ${format(value)} in ${sheet.name}. ${values.length} numeric values; ${indices.length-values.length} missing or nonnumeric values excluded.`;
    }
  }
  if(operation==='count')calculation.value=indices.length;
  const warning=sheet.formulaCount?` Formula cells use cached results only; ${sheet.uncachedFormulas||0} uncached results are missing. No formulas were recalculated.`:'';
  return {answer:`${answer}${warning}\n\n${referenceText(reference)}`,source:'local-spreadsheet',references:[reference],calculation};
}
