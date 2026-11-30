import {normalizeCalendarDate} from './date-normalization.js';
const normalized=value=>String(value).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const isBlank=value=>value==null||typeof value==='string'&&!value.trim();
const numeric=value=>{
  if(typeof value==='number')return Number.isFinite(value);
  if(typeof value!=='string'||!value.trim())return false;
  const raw=value.trim(),negative=/^\(.*\)$/.test(raw),formatted=raw.replace(/^\(|\)$/g,'').replace(/^[$€£₹]\s*/,'').replace(/\s*%$/,'');
  if(formatted.includes(',')&&!/^[+-]?(?:\d{1,3}(?:,\d{3})+)(?:\.\d*)?(?:[eE][+-]?\d+)?$/.test(formatted))return false;
  const text=formatted.replace(/,/g,'');
  return (!negative||!/[+-]/.test(text))&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text);
};
export function classifyColumn(name,rows){
  const header=normalized(name),values=rows.map(row=>row[name]).filter(value=>!isBlank(value)),present=values.length;
  if(!present)return {role:'free-text',type:'text',unique:0,eligibleAggregate:false};
  const numbers=values.filter(numeric).length,unique=new Set(values.map(String)).size;
  const exact=(regex,role)=>regex.test(header)?role:null;
  let role=exact(/^(s no|s no|serial|row|record|index|number)$/,'serial-number')
    ||exact(/\b(project code|project id|code|identifier| id|number|no)$|^(project|order|customer|employee) (code|id|number)$/,'identifier')
    ||exact(/\b(revision|rev|version)\b/,'revision')
    ||exact(/\b(stage|status|state|phase|category|type|class|priority)\b/,'category')
    ||exact(/\b(name|title|customer|project|employee|vendor|client)\b/,'name')
    ||exact(/\b(percent|percentage|rate|margin|ratio)\b/,'percentage')
    ||exact(/\b(amount|revenue|sales|profit|cost|price|budget|value|income|expense|payment)\b/,'financial-metric')
    ||exact(/\b(qty|quantity|units|count|volume|hours|days)\b/,'quantity')
    ||exact(/\b(date|created|updated|lead|due|start|end|closed|opened)\b/,'date');
  const dateRatio=values.filter(value=>typeof value!=='number'&&normalizeCalendarDate(value)!==null).length/present;
  if(role==='date'||dateRatio>=.8)role='date';
  else if(role==='serial-number'||role==='identifier'||role==='revision'||role==='category'||role==='name'){}
  else if(numbers/present>=.8)role='numeric';
  else if(unique<=Math.min(30,Math.max(2,Math.ceil(present*.25))))role='category';
  else role='free-text';
  const type=['date'].includes(role)?'date':['serial-number','identifier','revision','financial-metric','quantity','percentage','numeric'].includes(role)?'numeric':['category'].includes(role)?'category':'text';
  return {role,type,unique,eligibleAggregate:['financial-metric','quantity','percentage','numeric'].includes(role)};
}
export function classifyColumns(sheet){return Object.fromEntries(sheet.columns.map(name=>[name,classifyColumn(name,sheet.rows)]));}
