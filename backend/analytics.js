import crypto from "crypto";
import {classifyColumns} from './column-semantics.js';
import {normalizeCalendarDate} from './date-normalization.js';

export function normalizeQuestion(question) {
  return String(question || "").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

export function hashWorkbook(sheets) {
  const hash=crypto.createHash('sha256');
  for(const sheet of sheets){
    const part=crypto.createHash('sha256');
    if(sheet.contentHash)hash.update(sheet.contentHash);
    else {
      part.update(String(sheet.name||''));
      for(const row of sheet.rows)part.update(JSON.stringify(Object.fromEntries(Object.entries(row).sort(([a],[b])=>a.localeCompare(b)))));
      hash.update(part.digest('hex'));
    }
  }
  return hash.digest('hex');
}

export function parseNumeric(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const negative = /^\(.*\)$/.test(trimmed);
  const unwrapped = negative ? trimmed.slice(1, -1).trim() : trimmed;
  // Currency at the start, percent at the end, standard comma grouping only.
  const numericText = unwrapped.replace(/^([$\u20ac\u00a3\u20b9])\s*/, '').replace(/\s*%$/, '');
  if (!/^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(numericText)) return null;
  if (negative && /^[+-]/.test(numericText)) return null;
  const cleaned = numericText.replace(/,/g, '');
  const number = Number(cleaned) * (negative ? -1 : 1);
  return Number.isFinite(number) ? number : null;
}

export const isBlank = value => value === null || value === undefined || (typeof value === "string" && !value.trim());
const dateLike = value => {
  if(typeof value==='number')return false;
  return normalizeCalendarDate(value)!==null;
};
const groupValue = value => isBlank(value) ? "(blank)" : String(value);

export function filterDataset(sheet, options = {}) {
  const columns = sheet.columns || Object.keys(sheet.rows[0] || {});
  const search = String(options.search || "").trim().toLocaleLowerCase();
  const categoryColumn = columns.includes(options.categoryColumn) ? options.categoryColumn : "";
  let filters={};try{filters=typeof options.filters==='string'?JSON.parse(options.filters||'{}'):(options.filters||{});}catch{filters={};}
  if(!filters||typeof filters!=='object'||Array.isArray(filters))filters={};
  return sheet.rows.filter(row => {
    if(search&&!columns.some(c => String(row[c] ?? "").toLocaleLowerCase().includes(search)))return false;
    if(categoryColumn&&options.categoryValue!==undefined&&options.categoryValue!==''&&groupValue(row[categoryColumn])!==options.categoryValue)return false;
    for(const [column,value] of Object.entries(filters))if(columns.includes(column)&&value!==''&&value!=null&&groupValue(row[column])!==String(value))return false;
    const dateColumn=columns.includes(options.dateColumn)?options.dateColumn:'';
    if(dateColumn&&(options.dateFrom||options.dateTo)){const date=normalizeCalendarDate(row[dateColumn]);if(!date||(options.dateFrom&&date<options.dateFrom)||(options.dateTo&&date>options.dateTo))return false;}
    const numberColumn=columns.includes(options.numberColumn)?options.numberColumn:'';
    const hasMin=options.minValue!=null&&options.minValue!=='',hasMax=options.maxValue!=null&&options.maxValue!=='';
    if(numberColumn&&(hasMin||hasMax)){const n=parseNumeric(row[numberColumn]);if(n===null||(hasMin&&n<Number(options.minValue))||(hasMax&&n>Number(options.maxValue)))return false;}
    return true;
  });
}

export function previewDataset(sheet, options = {}) {
  const columns = sheet.columns || Object.keys(sheet.rows[0] || {});
  let rows = filterDataset(sheet, options);
  if(columns.includes(options.sort))rows=rows.slice();
  if (columns.includes(options.sort)) rows.sort((a, b) => {
    const left = a[options.sort], right = b[options.sort];
    const ln = parseNumeric(left), rn = parseNumeric(right);
    const comparison = isBlank(left) ? (isBlank(right) ? 0 : 1) : isBlank(right) ? -1 : ln !== null && rn !== null ? ln - rn : String(left).localeCompare(String(right), undefined, { numeric: true });
    return comparison * (options.direction === 'desc' ? -1 : 1);
  });
  const pageSize = Math.min(100, Math.max(1, parseInt(options.pageSize, 10) || 25));
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, parseInt(options.page, 10) || 1));
  return { columns, rows: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: rows.length, totalPages };
}

export function analyzeDataset(sheet, options = {}) {
  const columns = sheet.columns || Object.keys(sheet.rows[0] || {});
  const rows = filterDataset(sheet, options);
  const profile = source => Object.fromEntries(columns.map(column => {
    let present=0,numeric=0,dates=0;const values=new Set();
    for(const row of source){const value=row[column];if(isBlank(value))continue;present++;if(parseNumeric(value)!==null)numeric++;if(dateLike(value))dates++;values.add(String(value));}
    const unique=values.size;
    const type = !present ? 'text' : dates / present >= .8 ? 'date' : numeric / present >= .8 ? 'numeric' : unique <= Math.min(30, Math.max(2, Math.ceil(present * .25))) ? 'category' : 'text';
    return [column, { type, unique }];
  }));
  // Detect types from the full sheet, so filtering does not change chart columns.
  const semantic=classifyColumns({...sheet,columns,rows:sheet.rows});
  const inferred=profile(sheet.rows);
  const typeFor = (column, base) => {
    const { role } = semantic[column];
    if (role === 'category') return 'category';
    if (role === 'name' || role === 'free-text') return 'text';
    if (role === 'date') {
      const values = sheet.rows.map(row => row[column]).filter(value => !isBlank(value));
      const validDates = values.filter(value => normalizeCalendarDate(value) !== null).length;
      return values.length && validDates / values.length >= .8 ? 'date' : inferred[column].type;
    }
    return base;
  };
  const schema = sheet.analytics?.columnStats ? Object.fromEntries(columns.map(column=>[column,{...sheet.analytics.columnStats[column],...semantic[column],type:typeFor(column,sheet.analytics.columnStats[column].type),unique:sheet.analytics.columnStats[column].unique}])) : Object.fromEntries(columns.map(column=>[column,{...inferred[column],...semantic[column],type:typeFor(column,inferred[column].type)}]));
  const columnStats = Object.fromEntries(columns.map(column => {
    let missing = 0, numericCount = 0, sum = 0, min = Infinity, max = -Infinity, invalid = 0;
    const unique = new Set(); const type = schema[column].type;
    for (const row of rows) {
      const value = row[column];
      if (isBlank(value)) { missing++; continue; }
      unique.add(String(value));
      const n = parseNumeric(value);
      if (type === 'numeric' && n !== null) { numericCount++; sum += n; min = Math.min(min, n); max = Math.max(max, n); }
      else if ((type === 'numeric' && n === null) || (type === 'date' && !normalizeCalendarDate(value))) invalid++;
    }
    return [column, { type, count: rows.length, missing, unique: unique.size, invalid, numericCount, sum: numericCount ? sum : null, average: numericCount ? sum / numericCount : null, min: numericCount ? min : null, max: numericCount ? max : null }];
  }));
  const seen = new Set(); let duplicateRows = 0;
  for (const row of rows) { const key = crypto.createHash('sha256').update(JSON.stringify(columns.map(c => isBlank(row[c]) ? null : row[c]))).digest('hex'); if (seen.has(key)) duplicateRows++; else seen.add(key); }
  // Options always come from the original data, so a filtered value can be changed.
  const categories = sheet.analytics?.categories || Object.fromEntries(columns.filter(c => ['category', 'text'].includes(schema[c].type)).map(c => {const values=new Set();for(const row of sheet.rows){values.add(groupValue(row[c]));if(values.size===200)break;}return [c,[...values]];}));
  const numeric = columns.filter(c => schema[c].type === 'numeric');
  const category = columns.filter(c => schema[c].type === 'category');
  const dates = columns.filter(c => schema[c].type === 'date');
  let activeFilters={};try{activeFilters=typeof options.filters==='string'?JSON.parse(options.filters||'{}'):(options.filters||{});}catch{activeFilters={};}
  const filteredDimensions=new Set(Object.entries(activeFilters||{}).filter(([,value])=>value!==''&&value!=null).map(([column])=>column));
  if(options.categoryColumn&&options.categoryValue)filteredDimensions.add(options.categoryColumn);
  const statusColumn = columns.find(c => /status|staus|state/i.test(c) && ['category','text'].includes(schema[c].type) && rows.some(row=>!isBlank(row[c]))) || columns.find(c => /stage/i.test(c) && ['category','text'].includes(schema[c].type) && rows.some(row=>!isBlank(row[c])));
  const statusCounts = statusColumn ? [...rows.reduce((map,row)=>{const name=groupValue(row[statusColumn]).trim(),key=name.toLocaleLowerCase();const prior=map.get(key);map.set(key,{name:prior?.name||name,count:(prior?.count||0)+1});return map;},new Map())].map(([,value])=>value) : [];
  const groupCandidates=columns.filter(c=>{
    if(filteredDimensions.has(c)||schema[c].unique<=1||schema[c].unique>30)return false;
    if(!['category','text'].includes(schema[c].type))return false;
    const values=rows.map(row=>row[c]).filter(value=>!isBlank(value));
    if(values.length&&values.every(value=>parseNumeric(value)!==null))return false;
    return schema[c].type==='category'||['name','category'].includes(semantic[c]?.role);
  }).sort((a,b)=>{
    if(filteredDimensions.size){const nameA=semantic[a]?.role==='name'?0:1,nameB=semantic[b]?.role==='name'?0:1;if(nameA!==nameB)return nameA-nameB;}
    return schema[a].unique-schema[b].unique;
  });
  const automaticGroup = groupCandidates[0] || category.find(c=>schema[c].unique>1) || columns.find(c=>semantic[c]?.role==='name'&&schema[c].unique>1&&schema[c].unique<=30);
  const requestedGroup = columns.includes(options.groupColumn) && (schema[options.groupColumn].type==='category'||semantic[options.groupColumn]?.role==='name') && schema[options.groupColumn].unique>1 ? options.groupColumn : '';
  const groupColumn = requestedGroup || automaticGroup;
  const requestedAggregation = ['count','distinct-count','sum','average','minimum','maximum'].includes(options.aggregation) ? options.aggregation : 'count';
  const measureColumn = requestedAggregation==='distinct-count'&&columns.includes(options.measureColumn) ? options.measureColumn : columns.includes(options.measureColumn) && numeric.includes(options.measureColumn) && semantic[options.measureColumn]?.eligibleAggregate ? options.measureColumn : null;
  const aggregation = requestedAggregation==='count'||measureColumn?requestedAggregation:'count';
  const grouped = groupColumn ? [...rows.reduce((map, row) => {
    const key=groupValue(row[groupColumn]), item=map.get(key)||{count:0,values:[],distinct:new Set()};item.count++;
    if(measureColumn&&!isBlank(row[measureColumn])){item.distinct.add(String(row[measureColumn]));const value=parseNumeric(row[measureColumn]);if(value!==null)item.values.push(value);}
    map.set(key,item);return map;
  }, new Map())].map(([name,item])=>{
    const values=item.values,computed=aggregation==='count'?item.count:aggregation==='distinct-count'?item.distinct.size:aggregation==='sum'?(values.length?values.reduce((a,b)=>a+b,0):null):aggregation==='average'?(values.length?values.reduce((a,b)=>a+b,0)/values.length:null):aggregation==='minimum'?(values.length?Math.min(...values):null):(values.length?Math.max(...values):null);
    return aggregation==='count'?{name,count:item.count}:{name,count:item.count,value:computed};
  }).sort((a,b)=>(aggregation==='count'?b.count-a.count:(b.value??-Infinity)-(a.value??-Infinity))) : [];
  const barData = grouped.slice(0, 12);
  const pie = grouped.slice(0, 6);
  const otherGroups=grouped.slice(6),other=otherGroups.reduce((sum,item)=>sum+(aggregation==='count'?item.count:item.value||0),0);
  if (otherGroups.length) pie.push(aggregation==='count'?{name:'Other groups (combined)',count:other}:{name:'Other groups (combined)',count:otherGroups.reduce((sum,item)=>sum+item.count,0),value:other});
  const metric = numeric.find(c => semantic[c]?.eligibleAggregate) || null;
  const periodColumn = dates[0];
  const trend = periodColumn && metric ? [...rows.reduce((map, row) => {
    const n = parseNumeric(row[metric]);
    const normalizedDate=normalizeCalendarDate(row[periodColumn]);
    if (normalizedDate && n !== null) { const period = normalizedDate.slice(0, 7); map.set(period, (map.get(period) || 0) + n); }
    return map;
  }, new Map())].sort(([a], [b]) => a.localeCompare(b)).slice(-24).map(([period, value]) => ({ period, value })) : [];
  const missingValues = Object.values(columnStats).reduce((sum, s) => sum + s.missing, 0);
  const findings = [`${rows.length} records match the selected worksheet and filters.`, `${missingValues} missing cells; ${duplicateRows} duplicate rows beyond their first occurrence.`];
  const kpis = numeric.filter(c => semantic[c]?.eligibleAggregate).slice(0, 3).map(column => ({ column, label: `Average ${column}`, value: columnStats[column].average, hint: `${columnStats[column].numericCount} numeric values` }));
  for(const status of statusCounts)kpis.push({column:statusColumn,label:`${status.name} records`,value:status.count,hint:'verified status count'});
  if(statusColumn&&rows.length){const completed=statusCounts.filter(item=>/complete|closed|done/i.test(item.name)).reduce((sum,item)=>sum+item.count,0);kpis.push({column:statusColumn,label:'Completion rate',value:completed/rows.length*100,hint:'percent of matching records'});}
  for (const { column } of kpis) { const s = columnStats[column]; if (s.numericCount) findings.push(`${column}: average ${s.average.toLocaleString('en', { maximumFractionDigits: 4 })}; range ${s.min} to ${s.max} (${s.numericCount} numeric values).`); }
  if (grouped[0]) findings.push(`${grouped[0].name} is the largest ${groupColumn} group: ${grouped[0].count} records (${rows.length ? (grouped[0].count / rows.length * 100).toFixed(1) : 0}%).`);
  const warnings = [];
  if(sheet.headerRow>1) warnings.push(`Headers detected on Excel row ${sheet.headerRow}; preceding title/blank rows are excluded from records.`);
  if (sheet.formulaCount) warnings.push(`${sheet.formulaCount} formula cells: cached results only; formulas were not recalculated. ${sheet.uncachedFormulas || 0} cells without cached results are missing.`);
  const invalidValues = Object.values(columnStats).reduce((n, s) => n + s.invalid, 0);
  if (invalidValues) warnings.push(`${invalidValues} values do not match their inferred numeric/date column type and are excluded from those calculations.`);
  warnings.push('Types inferred from nonblank values (80% threshold). Dates use ISO YYYY-MM-DD. Numeric text retains its displayed units; percentages are percentage points. Blank physical Excel rows are excluded.');
  return { sheetName: sheet.name, rowCount: rows.length, totalRowCount: sheet.rows.length, columnCount: columns.length, duplicateRows, missingValues, invalidValues, completeness: rows.length * columns.length ? (1 - missingValues / (rows.length * columns.length)) * 100 : null, columnStats, columns, roles:Object.fromEntries(columns.map(c=>[c,semantic[c].role])), types: { numeric, category, date: dates, text: columns.filter(c => schema[c].type === 'text') }, categories, kpis, findings, warnings,
    statusColumn, statusCounts, charts: { bar: { title: groupColumn ? (aggregation==='count'?`Records by ${groupColumn}`:`${measureColumn} ${aggregation} by ${groupColumn}`) : 'Records by category', data: barData, omittedGroups: Math.max(0, grouped.length - 12), groupColumn, measureColumn, aggregation, valueKey:aggregation==='count'?'count':'value' }, pie, trend: { title: periodColumn && metric ? `${metric} by month` : 'Monthly trend', data: trend, valueColumn: metric || null, dateColumn: periodColumn || null } }, filteredRows: rows };
}

export function summarizeSheet(sheet) {
  const columns = Object.keys(sheet.rows[0] || {});
  const columnStats = Object.fromEntries(columns.map(column => {
    const values = sheet.rows.map(row => row[column]);
    const numericValues = values.map(parseNumeric).filter(value => value !== null);
    const present = values.filter(value => value !== null && value !== undefined && String(value).trim() !== "");
    const sum = numericValues.reduce((total, value) => total + value, 0);
    return [column, {
      type: numericValues.length && numericValues.length >= present.length * 0.7 ? "numeric" : "categorical",
      count: values.length,
      missing: values.length - present.length,
      unique: new Set(present.map(value => String(value).trim().toLocaleLowerCase())).size,
      numericCount: numericValues.length,
      sum: numericValues.length ? sum : null,
      average: numericValues.length ? sum / numericValues.length : null,
      min: numericValues.length ? numericValues.reduce((best, value) => Math.min(best, value), Infinity) : null,
      max: numericValues.length ? numericValues.reduce((best, value) => Math.max(best, value), -Infinity) : null
    }];
  }));
  const serialized = new Set();
  let duplicateRows = 0;
  for (const row of sheet.rows) {
    const key = JSON.stringify(row, columns);
    if (serialized.has(key)) duplicateRows++;
    serialized.add(key);
  }
  return { sheetName: sheet.name, rowCount: sheet.rows.length, columnCount: columns.length, duplicateRows, columnStats };
}

function findColumn(sheet, query, predicate = () => true) {
  const columns = Object.keys(sheet.rows[0] || {}).filter(predicate);
  const lower = query.toLocaleLowerCase();
  return columns.find(column => lower.includes(column.toLocaleLowerCase()))
    || columns.find(column => column.toLocaleLowerCase().split(/\W+/).some(word => word.length > 2 && lower.includes(word)))
    || null;
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(value);
}

export function answerLocally(sheets, question) {
  const q = normalizeQuestion(question);
  const targetSheet = sheets.find(sheet => q.includes(sheet.name.toLocaleLowerCase())) || sheets[0];
  if (!targetSheet) return null;
  if (/\b(recommendations?|comprehensive analysis|full analysis|trends? and anomalies)\b/.test(q)) return null;
  const stats = summarizeSheet(targetSheet);
  const rows = targetSheet.rows;
  if (/\b(duplicate|duplicated)\b/.test(q)) return `There are ${stats.duplicateRows} duplicate rows in ${targetSheet.name}.`;
  if (/\b(how many|number of|count of)\b.*\b(rows?|records?)\b|\b(row|record) count\b/.test(q)) {
    return `There are ${stats.rowCount} data rows in ${targetSheet.name}.`;
  }
  if (/\b(missing|null|blank|empty)\b/.test(q)) {
    const columns = Object.entries(stats.columnStats).filter(([, value]) => value.missing > 0).map(([name, value]) => `${name}: ${value.missing}`);
    return columns.length ? `Missing values in ${targetSheet.name}: ${columns.join(", ")}.` : `There are no missing values in ${targetSheet.name}.`;
  }
  const numericColumns = Object.keys(stats.columnStats).filter(column => stats.columnStats[column].type === "numeric");
  const metricColumn = findColumn(targetSheet, q, column => stats.columnStats[column].type === "numeric")
    || (numericColumns.length && /\b(value|amount|total|sum|average|avg|mean|highest|lowest|maximum|minimum)\b/.test(q) ? numericColumns[0] : null);
  if (/\b(rank|ranking|sort|sorted|top)\b/.test(q) && metricColumn) {
    const categoryColumn = findColumn(targetSheet, q, column => column !== metricColumn && stats.columnStats[column].type === "categorical");
    const rankedRows = rows.map(row => ({ row, value: parseNumeric(row[metricColumn]) })).filter(item => item.value !== null).sort((a, b) => b.value - a.value).slice(0, 10);
    if (rankedRows.length) return `Ranking by ${metricColumn} in ${targetSheet.name}: ${rankedRows.map((item, index) => `${index + 1}. ${categoryColumn ? item.row[categoryColumn] : `Row ${rows.indexOf(item.row) + 1}`} (${formatNumber(item.value)})`).join("; ")}.`;
  }
  if (/\b(percent(?:age)?|share|proportion)\b/.test(q) && metricColumn && /\b(total|overall|each|by|per|category)\b/.test(q)) {
    const total = stats.columnStats[metricColumn].sum;
    const categoryColumn = findColumn(targetSheet, q, column => column !== metricColumn && stats.columnStats[column].type === "categorical");
    if (total && categoryColumn) {
      const groups = new Map();
      for (const row of rows) {
        const value = parseNumeric(row[metricColumn]);
        if (value !== null) groups.set(String(row[categoryColumn] ?? "(blank)"), (groups.get(String(row[categoryColumn] ?? "(blank)")) || 0) + value);
      }
      return `Share of total ${metricColumn} by ${categoryColumn}: ${[...groups].map(([name, value]) => `${name}: ${formatNumber(value / total * 100)}%`).join("; ")}.`;
    }
    if (total) return `${metricColumn} totals ${formatNumber(total)}; 100% of the recorded total.`;
  }
  if (/\b(growth|growth rate|percent(?:age)? change|increased by|decreased by)\b/.test(q) && metricColumn) {
    const periodColumn = findColumn(targetSheet, q, column => /date|month|period|quarter|year/i.test(column) && stats.columnStats[column].type === "categorical");
    if (periodColumn) {
      const points = new Map();
      for (const row of rows) {
        const value = parseNumeric(row[metricColumn]);
        if (value === null) continue;
        const period = String(row[periodColumn] ?? "(blank)");
        points.set(period, (points.get(period) || 0) + value);
      }
      const series = [...points];
      if (series.length >= 2 && series[0][1] !== 0) {
        const change = (series.at(-1)[1] - series[0][1]) / Math.abs(series[0][1]) * 100;
        return `${metricColumn} changed ${change >= 0 ? "by" : "by"} ${formatNumber(change)}% from ${series[0][0]} (${formatNumber(series[0][1])}) to ${series.at(-1)[0]} (${formatNumber(series.at(-1)[1])}) in ${targetSheet.name}.`;
      }
    }
  }
  if (/\b(profit|loss)\b/.test(q)) {
    const profitColumn = findColumn(targetSheet, q, column => /profit|loss/i.test(column) && stats.columnStats[column].type === "numeric");
    if (profitColumn) return `${profitColumn} totals ${formatNumber(stats.columnStats[profitColumn].sum)} across ${stats.columnStats[profitColumn].numericCount} numeric values in ${targetSheet.name}.`;
  }
  if (/\b(trend|monthly|month|compare|comparison|over time)\b/.test(q) && metricColumn) {
    const periodColumn = findColumn(targetSheet, q, column => /date|month|period|year/i.test(column) && stats.columnStats[column].type === "categorical");
    if (periodColumn) {
      const points = new Map();
      for (const row of rows) {
        const value = parseNumeric(row[metricColumn]);
        if (value === null) continue;
        const period = String(row[periodColumn] ?? "(blank)");
        points.set(period, (points.get(period) || 0) + value);
      }
      const series = [...points].slice(-12);
      if (series.length) return `${metricColumn} trend in ${targetSheet.name}: ${series.map(([period, value]) => `${period} ${formatNumber(value)}`).join("; ")}.`;
    }
  }
  if (/\b(average|avg|mean)\b/.test(q) && metricColumn) return `The average ${metricColumn} is ${formatNumber(stats.columnStats[metricColumn].average)} in ${targetSheet.name}.`;
  if (/\b(sum|total|combined)\b/.test(q) && metricColumn && !/\b(by|per|category|grouped|group)\b/.test(q)) return `The total ${metricColumn} is ${formatNumber(stats.columnStats[metricColumn].sum)} in ${targetSheet.name}.`;
  if (/\b(by|per|category|grouped|group)\b/.test(q) && metricColumn) {
    const categoryColumn = findColumn(targetSheet, q, column => stats.columnStats[column].type === "categorical");
    if (categoryColumn) {
      const groups = new Map();
      for (const row of rows) {
        const name = String(row[categoryColumn] ?? "(blank)");
        const value = parseNumeric(row[metricColumn]);
        const group = groups.get(name) || { count: 0, sum: 0 };
        group.count++;
        if (value !== null) group.sum += value;
        groups.set(name, group);
      }
      const report = [...groups].map(([name, group]) => `${name}: ${formatNumber(group.sum)} (${group.count} rows)`).join("; ");
      return `Total ${metricColumn} by ${categoryColumn} in ${targetSheet.name}: ${report}.`;
    }
  }
  if (/\b(highest|maximum|max|largest|most)\b/.test(q) && metricColumn) {
    const value = rows.reduce((best, row) => Math.max(best, parseNumeric(row[metricColumn]) ?? -Infinity), -Infinity);
    const row = rows.find(item => parseNumeric(item[metricColumn]) === value);
    return row ? `The highest ${metricColumn} is ${formatNumber(value)}${Object.entries(row).filter(([key]) => key !== metricColumn).slice(0, 2).map(([key, cell]) => ` (${key}: ${cell})`).join("")}.` : null;
  }
  if (/\b(lowest|minimum|min|smallest|least)\b/.test(q) && metricColumn) {
    const value = rows.reduce((best, row) => Math.min(best, parseNumeric(row[metricColumn]) ?? Infinity), Infinity);
    const row = rows.find(item => parseNumeric(item[metricColumn]) === value);
    return row ? `The lowest ${metricColumn} is ${formatNumber(value)}${Object.entries(row).filter(([key]) => key !== metricColumn).slice(0, 2).map(([key, cell]) => ` (${key}: ${cell})`).join("")}.` : null;
  }
  if (/\b(columns?|fields?)\b/.test(q) && /\b(how many|number|list|what|which)\b/.test(q)) return `There are ${stats.columnCount} columns: ${Object.keys(stats.columnStats).join(", ")}.`;
  if (/\b(outlier|anomal|unusual)\w*\b/.test(q)) {
    const columns = numericColumns.map(column => {
      const values = rows.map(row => parseNumeric(row[column])).filter(value => value !== null).sort((a, b) => a - b);
      if (values.length < 4) return null;
      const q1 = values[Math.floor((values.length - 1) * 0.25)];
      const q3 = values[Math.floor((values.length - 1) * 0.75)];
      const spread = q3 - q1;
      const low = q1 - 1.5 * spread, high = q3 + 1.5 * spread;
      const outliers = rows.filter(row => { const value = parseNumeric(row[column]); return value !== null && (value < low || value > high); });
      return outliers.length ? `${column}: ${outliers.length} outlier(s)` : null;
    }).filter(Boolean);
    return columns.length ? `Potential outliers in ${targetSheet.name}: ${columns.join("; ")}.` : `No IQR outliers were detected in ${targetSheet.name}.`;
  }
  if (/\b(summary|summarize|summarise|overview|key metrics|financial summary)\b/.test(q) && !/\brecommendations?\b/.test(q)) {
    const numeric = Object.entries(stats.columnStats).filter(([, value]) => value.type === "numeric");
    return `${targetSheet.name} has ${stats.rowCount} rows and ${stats.columnCount} columns. ${numeric.slice(0, 5).map(([name, value]) => `${name}: total ${formatNumber(value.sum)}, average ${formatNumber(value.average)}, range ${formatNumber(value.min)} to ${formatNumber(value.max)}`).join(". ")}. ${stats.duplicateRows} duplicate rows were found.`;
  }
  return null;
}

export function buildCompactSheetContext(sheets, question, maxRows = 30, maxChars = 14000) {
  const q = normalizeQuestion(question);
  const requestedSheet = sheets.find(sheet => q.includes(sheet.name.toLocaleLowerCase()));
  const chosen = requestedSheet ? [requestedSheet] : sheets;
  const result = chosen.map(sheet => {
    const stored = sheet.analytics || summarizeSheet(sheet);
    const semanticRows=sheet.preview||sheet.rows||[],semanticColumns=sheet.columns||Object.keys(semanticRows[0]||{});
    const semantic=stored.roles?Object.fromEntries(Object.entries(stored.roles).map(([column,role])=>[column,{role,eligibleAggregate:['financial-metric','quantity','percentage','numeric'].includes(role)}])):classifyColumns({...sheet,columns:semanticColumns,rows:semanticRows});
    const safeColumnStats=Object.fromEntries(Object.entries(stored.columnStats||{}).filter(([column])=>semantic[column]?.eligibleAggregate));
    const stats = {sheetName:stored.sheetName,rowCount:stored.rowCount,columnCount:stored.columnCount,duplicateRows:stored.duplicateRows,missingValues:stored.missingValues,columnStats:safeColumnStats,roles:Object.fromEntries(Object.entries(semantic).map(([column,value])=>[column,value.role])),warnings:stored.warnings};
    const terms = q.match(/[\p{L}\p{N}]{3,}/gu) || [];
    const rankedRows = (sheet.preview || sheet.rows).map((row, index) => ({ row, index, score: terms.reduce((score, term) => score + (JSON.stringify(row).toLocaleLowerCase().includes(term) ? 1 : 0), 0) }))
      .sort((a, b) => b.score - a.score || a.index - b.index).slice(0, maxRows).sort((a, b) => a.index - b.index).map(item => item.row);
    return { sheet: sheet.name, statistics: stats, relevantRows: rankedRows, sampleOnly: Boolean(sheet.preview), formulaWarning: sheet.formulaCount ? `${sheet.uncachedFormulas || 0} formulas lack cached results. Values are cached, never recalculated.` : undefined };
  });
  let context = JSON.stringify(result);
  while (context.length > maxChars && maxRows > 3) {
    maxRows = Math.floor(maxRows / 2);
    for (const item of result) item.relevantRows = item.relevantRows.slice(0, maxRows);
    context = JSON.stringify(result);
  }
  if(context.length>maxChars)context=JSON.stringify(result.map(item=>({sheet:item.sheet,rowCount:item.statistics.rowCount,columnCount:item.statistics.columnCount,note:'Detailed statistics exceed context budget. Ask for an explicit worksheet and metric for exact calculations.'})));
  return { context, sheetKey: requestedSheet?.name || "all-sheets" };
}
