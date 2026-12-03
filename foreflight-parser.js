'use strict';
// Conservative extraction: absent/conflicting fields remain empty for pilot review.
function extractPlan(text) {
  if(typeof text!=='string'||text.length>120000)throw Error('DOCUMENT_TEXT_LIMIT');
  const source=text.replace(/\r/g,'').replace(/[\u00a0\t]+/g,' ');
  const headers=[...source.matchAll(/(?:^|\n)\s*([A-Z]{4})\s*(?:[–—-]|to)\s*([A-Z]{4})\s*\(([^)\n]{1,80})\)\s+in\s+(N[0-9][A-Z0-9]{0,5})\b/gi)];
  // ForeFlight Mobile's combined export has no product/Navlog title. Require
  // its route/date/tail header and independent summary/fuel/form sections.
  const mobileNavlog=headers.length>0&&/\bSUMMARY\s*&\s*TIMES\b/.test(source)&&/\bFUEL\s*&\s*WEIGHTS\b/.test(source)&&/\bICAO FLIGHT PLAN\b/.test(source)&&['Block Fuel','Taxi Fuel','Flight Fuel'].every(label=>source.includes(label));
  if(!mobileNavlog&&!/foreflight|nav\s*log|navigation\s*log|\(\s*FPL-/i.test(source))throw Error('NOT_A_FLIGHT_PLAN_DOCUMENT');
  const warnings=[],fields={},evidence={},candidates={};
  function put(name,values,label){
    candidates[name]=[...(candidates[name]||[]),...values];
    const unique=[...new Set(candidates[name].filter(v=>v!==null&&v!==undefined&&v!==''))];
    fields[name]=unique.length===1?unique[0]:null;
    evidence[name]=unique.length===1?label:unique.length>1?'Conflicting values':'Not found';
    if(unique.length>1)warnings.push(`Conflicting ${name.replaceAll('_',' ')}; enter it after checking the PDF.`);
  }
  const matches=re=>[...source.matchAll(re)].map(m=>m[1].trim());
  put('registration',matches(/\b(?:Aircraft(?:\s+(?:ID|Identification|Registration))?|Registration|Tail(?:\s+Number)?)\s*[:#]?\s*(N[0-9][A-Z0-9]{0,5})\b/gi).concat(matches(/\(\s*FPL-([A-Z0-9]{2,7})-/g),headers.map(m=>m[4])).map(v=>v.toUpperCase()),'Aircraft / Navlog header / ICAO flight plan');
  for(const [name,label] of [['departure','Departure|Origin|From'],['destination','Destination|To'],['alternate','Alternate(?:\s+1)?']])
    put(name,matches(new RegExp(`(?:^|\\n)\\s*(?:${label})(?!\\s*(?:Fuel|Burn)\\b)\\s*[:]?\\s*([A-Z]{4})\\b`,'gi')).map(v=>v.toUpperCase()),'Labeled airport');
  if(headers.length){put('departure',headers.map(m=>m[1].toUpperCase()),'Navlog route/date/tail header');put('destination',headers.map(m=>m[2].toUpperCase()),'Navlog route/date/tail header');}
  // ICAO message fields are extracted only from a complete FPL message.
  const messages=source.match(/\(\s*FPL-[\s\S]*?\)/g)||[];
  const dep=[],dest=[],alt=[],dof=[];
  // Printed ICAO forms are not compact (FPL-...) messages. Their item 18 date
  // must also participate in conflict detection against the Navlog header.
  for(const form of source.split(/ICAO FLIGHT PLAN/i).slice(1)){
    const other=form.match(/18\s+OTHER INFORMATION([\s\S]*?)(?=SUPPLEMENTARY INFORMATION|19\s+ENDURANCE|$)/i)?.[1]||'';
    for(const m of other.matchAll(/\bDOF\/(\d{6})\b/g))dof.push(`20${m[1].slice(0,2)}-${m[1].slice(2,4)}-${m[1].slice(4)}`);
  }
  for(const msg of messages){
    const parts=msg.replace(/\s+/g,' ').split('-').map(v=>v.trim());
    if(parts.length>=8){
      const d=parts[5]?.match(/^([A-Z]{4})\d{4}\b/),a=parts[7]?.match(/^([A-Z]{4})\d{4}(?:\s+([A-Z]{4}))?/);
      if(d)dep.push(d[1]);if(a){dest.push(a[1]);if(a[2])alt.push(a[2]);}
    }
    for(const m of msg.matchAll(/\bDOF\/(\d{6})\b/g))dof.push(`20${m[1].slice(0,2)}-${m[1].slice(2,4)}-${m[1].slice(4)}`);
  }
  for(const [name,values]of [['departure',dep],['destination',dest],['alternate',alt]])if(values.length)put(name,[fields[name],...values],'Labeled airport / ICAO message');
  const monthNames=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const headerDates=headers.flatMap(h=>{const m=h[3].match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})(?:\s|$)/);if(!m)return [];const month=monthNames.indexOf(m[1].slice(0,3).toLowerCase())+1;return month?[`${m[3]}-${String(month).padStart(2,'0')}-${m[2].padStart(2,'0')}`]:[];});
  put('date',matches(/(?:^|\n)\s*(?:Flight Date|Date|Departure Date)\s*:?\s*(\d{4}-\d{2}-\d{2})\b/gi).concat(dof,headerDates),'Navlog date / ISO date / ICAO DOF (verify local trip date)');
  if(fields.date&&!validDate(fields.date)){fields.date=null;evidence.date='Invalid date';}
  for(const [name,label] of [['fob_lb','Ramp Fuel|Fuel on Board|FOB'],['block_fuel_lb','Block Fuel'],['trip_lb','Trip Fuel(?: Burn)?'],['flight_fuel_lb','Flight Fuel'],['taxi_lb','Taxi Fuel|Taxi Burn'],['tow_lb','TOW'],['elw_lb','ELW'],['zfw_lb','ZFW'],['landing_fuel_lb','Landing Fuel']]){
    const pattern=new RegExp(`(?:^|\\n)\\s*(?:${label})\\s*:?\\s*([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*(?:lb|lbs|pounds)\\b`,'gi');
    put(name,matches(pattern).map(v=>Number(v.replaceAll(',',''))),'Explicitly labeled pounds; verify fuel definition');
  }
  if(fields.flight_fuel_lb!==null){
    const {flight_fuel_lb:flight,taxi_lb:taxi,tow_lb:tow,elw_lb:elw,block_fuel_lb:block,landing_fuel_lb:landing}=fields;
    // This export's cumulative Flight Fuel includes taxi. Confirm both the
    // airborne weight loss and block-to-landing balance before subtracting it.
    if(mobileNavlog&&[flight,taxi,tow,elw,block,landing].every(Number.isFinite)&&flight>=taxi&&tow>=elw&&Math.abs((tow-elw)-(flight-taxi))<=1&&Math.abs((block-landing)-flight)<=1){
      put('trip_lb',[flight-taxi],'ForeFlight Flight Fuel minus Taxi Fuel; verified against TOW − ELW and Block Fuel − Landing Fuel');
      warnings.push('This ForeFlight Flight Fuel total includes taxi. Proposed trip burn subtracts the separately imported taxi fuel; verify both values.');
    }else warnings.push('Flight Fuel is reference only: its taxi inclusion could not be verified. Enter airborne trip burn separately after checking the PDF.');
  }
  put('route',matches(/(?:^|\n)\s*Route\s*:\s*([^\n]{1,500})/gi),'Labeled route');
  warnings.push('Check every field against the ForeFlight PDF. Dates may be UTC; confirm the intended local trip date.');
  warnings.push('FOB is ramp fuel. Trip burn excludes taxi, reserves and fuel remaining at landing. Confirm the ForeFlight fuel definitions before creating the trip.');
  if(fields.block_fuel_lb!==null)warnings.push('ForeFlight Block Fuel is reference only and is NOT automatically treated as ramp FOB. Enter/confirm actual ramp fuel, including the separate taxi allowance.');
  // Item 19 is total people, including crew. Read only the identified ICAO
  // supplementary form, never an arbitrary P/ token elsewhere in a briefing.
  const forms=source.split(/ICAO FLIGHT PLAN/i).slice(1),people=[];
  for(const form of forms){
    const section=form.match(/SUPPLEMENTARY INFORMATION[\s\S]*?(?=SURVIVAL EQUIPMENT|$)/i)?.[0];
    if(!section||!section.includes('PERSONS ON BOARD'))continue;
    for(const m of section.matchAll(/\bP\s*\/\s*((?:\d[ \t]*){1,3})(?=\s*(?:[⇒→─—-]|R\s*\/|\n|$))/g))people.push(Number(m[1].replace(/\s/g,'')));
  }
  put('persons_on_board',people,'ICAO item 19 — total people including crew');
  const total=fields.persons_on_board;
  put('passenger_count',Number.isInteger(total)&&total>=2&&total<=14?[total-2]:[],'Total people minus two crew — confirm before creating');
  if(total!==null&&fields.passenger_count===null)warnings.push('People on board cannot be converted using two crew. Enter and confirm passenger count manually.');
  warnings.push('Passenger count assumes two crew. Confirm the proposed count. Passenger weights, seating, baggage, runways, weather and pilot acknowledgments are not imported.');
  return proposeRampFuel({parser_version:2,fields,evidence,warnings,format:mobileNavlog?'foreflight-mobile-combined-v1':'generic-flight-plan'});
}
// Also applies to pending imports stored before planned FOB migration existed.
// This proposes a plan value only; it never verifies actual fuel or edits a trip.
function proposeRampFuel(parsed){
 const f=parsed.fields,e=parsed.evidence;
 if(!f||!e||f.fob_lb!==null||e.fob_lb==='Conflicting values')return parsed;
 const mobile=parsed.format==='foreflight-mobile-combined-v1'||(!parsed.format&&e.departure==='Navlog route/date/tail header'&&String(e.trip_lb).startsWith('ForeFlight Flight Fuel minus Taxi Fuel;'));
 const {block_fuel_lb:block,flight_fuel_lb:flight,taxi_lb:taxi,trip_lb:trip,tow_lb:tow,elw_lb:elw,landing_fuel_lb:landing,zfw_lb:zfw}=f;
 if(!mobile||![block,flight,taxi,trip,tow,elw,landing].every(v=>Number.isFinite(v)&&v>=0)||block<=0||tow<elw||Math.abs(flight-taxi-trip)>1||Math.abs(tow-elw-trip)>1||Math.abs(block-flight-landing)>1)return parsed;
 if(e.zfw_lb==='Conflicting values'||(zfw!==undefined&&zfw!==null&&(!Number.isFinite(zfw)||Math.abs(zfw+block-taxi-tow)>1||Math.abs(zfw+landing-elw)>1)))return parsed;
 f.fob_lb=block;parsed.fob_source='planned_block_fuel';
 e.fob_lb='ForeFlight planned ramp FOB from Block Fuel, including taxi; verify actual fuel';
 parsed.warnings=(parsed.warnings||[]).filter(w=>!w.startsWith('ForeFlight Block Fuel is reference only'));
 parsed.warnings.push('Planned ramp FOB is transferred from ForeFlight Block Fuel, including taxi. Confirm actual fuel before flight; the FOB verification remains unchecked.');
 return parsed;
}
function validDate(v){return /^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v+'T12:00:00Z').toISOString().slice(0,10)===v;}
module.exports={extractPlan,validDate,proposeRampFuel};
