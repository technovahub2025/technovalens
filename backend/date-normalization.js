const pad=value=>String(value).padStart(2,'0');
const valid=(year,month,day)=>{
  if(!Number.isInteger(year)||year<1000||year>9999||month<1||month>12||day<1||day>31)return null;
  const date=new Date(Date.UTC(year,month-1,day));
  return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day?`${year}-${pad(month)}-${pad(day)}`:null;
};
const monthNames=new Map('january february march april may june july august september october november december'.split(' ').flatMap((name,index)=>[[name,index+1],[name.slice(0,3),index+1]]));
monthNames.set('sept',9);
export function normalizeCalendarDate(value,{date1904=false,locale=process.env.SPREADSHEET_DATE_LOCALE||'en-GB',twoDigitYearPivot=50}={}){
  if(value instanceof Date)return Number.isNaN(value.valueOf())?null:`${value.getUTCFullYear()}-${pad(value.getUTCMonth()+1)}-${pad(value.getUTCDate())}`;
  if(typeof value==='number'&&Number.isFinite(value)){
    const whole=Math.floor(value);if(whole<0||whole>2958465)return null;
    if(!date1904&&whole===60)return null;
    const epoch=date1904?24107:whole<60?25568:25569;
    const milliseconds=(whole-epoch)*86400000;
    const date=new Date(milliseconds);return Number.isFinite(date.valueOf())?`${date.getUTCFullYear()}-${pad(date.getUTCMonth()+1)}-${pad(date.getUTCDate())}`:null;
  }
  if(typeof value!=='string'||!value.trim())return null;
  const text=value.trim();
  let match=text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);if(match)return valid(+match[1],+match[2],+match[3]);
  match=text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/);
  if(match){let a=+match[1],b=+match[2],year=+match[3];if(year<100)year+=year<twoDigitYearPivot?2000:1900;
    if(a>12)return valid(year,b,a);if(b>12)return valid(year,a,b);
    const dayFirst=/^(en-GB|en-IN|en-AU|en-NZ|fr|de|es|it|pt)/i.test(locale);
    return dayFirst?valid(year,b,a):valid(year,a,b);
  }
  match=text.match(/^(\d{1,2})\s+([\p{L}.]+)\s+(\d{2}|\d{4})$/u)||text.match(/^([\p{L}.]+)\s+(\d{1,2}),?\s+(\d{2}|\d{4})$/u);
  if(match){const monthFirst=/^[\p{L}]/u.test(match[1]),day=+(monthFirst?match[2]:match[1]),name=(monthFirst?match[1]:match[2]).replace(/\.$/,'').toLowerCase(),m=monthNames.get(name);let year=+(monthFirst?match[3]:match[3]);if(year<100)year+=year<twoDigitYearPivot?2000:1900;return m?valid(year,m,day):null;}
  return null;
}
