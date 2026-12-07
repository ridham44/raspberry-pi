// English / Gujarati text for the AI reports page. Room names stay in English (they are the cameras' names).
export type Lang = "en" | "gu";

const en = {
  title: "AI reports",
  desc: "Team behaviour from the live camera analysis, and the organisational-behaviour reports AI writes from it. Room and team level only: no individuals, no images.",
  lang: "Language",
  reportToday: "Report on today", generate: "Generate now",
  analysing: "Analysing", noAiCam: "no AI camera", offline: "Reporter offline",
  next: "Next automatic report", updated: "Figures updated", waiting: "waiting",
  peopleInView: "People in view", last10: "last 10 min, all AI rooms",
  peakToday: "Peak today", noData: "no data yet",
  computerWork: "Computer work", shareSeen: "share of people seen", standing: "Standing",
  observed: "Observed today", rooms: "rooms",
  reportsToday: "AI reports today", hourly: "hourly, 10:00–18:00", cost: "cost",
  today: "Today", showAs: "Show as", charts: "Charts", tables: "Tables",
  p1t: "People in each room", p1s: "Average people in view, 10-minute steps",
  p2t: "What the team was doing, by room", p2s: "Share of people seen, whole day so far",
  p3t: "Activity through the day", p3s: "All AI rooms together, share of people seen per 10 minutes",
  p4t: "Movement", p4s: "Share of people standing, 10-minute steps",
  p5t: "Day by day", p5s: "Computer work share per room, last 14 days",
  emptyToday: "No camera data yet today.", buildsUp: "Builds up from today onwards.",
  time: "Time", room: "Room", day: "Day", avg: "avg", peak: "peak", todaySuffix: "today",
  onDemand: "on demand", noDataTag: "no data", failed: "failed",
  noReports: "No reports yet. Reports come every hour in office time (10:00–18:00), or press Generate now.",
  select: "Select a report.", genDemand: "generated on demand", automatic: "automatic",
  avgPeople: "avg people", occupied: "occupied", minObserved: "min observed",
  peopleDuring: "People in view during this report (10-minute steps)",
  writtenBy: "Written by", fromEst: "from camera estimates",
  caution: "Camera-based numbers can be wrong (people hidden or off-camera, posture or activity misread). Use as a conversation starter, never to judge individuals.",
  translating: "The Gujarati version is being prepared… (about 30 seconds)",
  ask: "Ask the AI", askDesc: "Ask anything about today's camera data. The AI answers from the recorded numbers, usually within 30 seconds.",
  askPh: "e.g. How much time did the team spend on phones today?", askBtn: "Ask",
  analysingData: "Analysing the camera data…", noQ: "No questions yet.", typeQ: "Please type a question.",
  newReady: "New AI report ready", slow: "The report is taking longer than usual", pcRunning: "Is the PC running?",
  askFail: "Could not ask for a report", generating: "Generating report…", takes: "This takes about 20–60 seconds.",
  noAnswer: "No answer yet", tryAgain: "Is the PC running? Try again in a minute.", sendFail: "Could not send the question",
};

const gu: typeof en = {
  title: "AI અહેવાલો",
  desc: "લાઇવ કેમેરા વિશ્લેષણ પરથી ટીમનું વર્તન, અને તેના આધારે AI દ્વારા લખાયેલા સંસ્થાકીય વર્તનના અહેવાલો. ફક્ત રૂમ અને ટીમ સ્તરે: કોઈ વ્યક્તિગત માહિતી નહીં, કોઈ ફોટા નહીં.",
  lang: "ભાષા",
  reportToday: "આજનો અહેવાલ", generate: "હમણાં બનાવો",
  analysing: "વિશ્લેષણ ચાલુ:", noAiCam: "કોઈ AI કેમેરા નથી", offline: "રિપોર્ટર ઓફલાઇન",
  next: "આગલો આપોઆપ અહેવાલ", updated: "આંકડા અપડેટ થયા", waiting: "બાકી",
  peopleInView: "દેખાતા લોકો", last10: "છેલ્લી 10 મિનિટ, બધા AI રૂમ",
  peakToday: "આજની ટોચ", noData: "હજી ડેટા નથી",
  computerWork: "કમ્પ્યુટર પર કામ", shareSeen: "દેખાયેલા લોકોનો હિસ્સો", standing: "ઊભા",
  observed: "આજે નિરીક્ષણ", rooms: "રૂમ",
  reportsToday: "આજના AI અહેવાલો", hourly: "દર કલાકે, 10:00–18:00", cost: "ખર્ચ",
  today: "આજે", showAs: "આ રીતે બતાવો", charts: "ચાર્ટ", tables: "કોષ્ટક",
  p1t: "દરેક રૂમમાં લોકો", p1s: "સરેરાશ દેખાતા લોકો, 10 મિનિટના ગાળામાં",
  p2t: "રૂમ પ્રમાણે ટીમ શું કરી રહી હતી", p2s: "દેખાયેલા લોકોનો હિસ્સો, આજે અત્યાર સુધી",
  p3t: "દિવસ દરમિયાન પ્રવૃત્તિ", p3s: "બધા AI રૂમ સાથે, દર 10 મિનિટે દેખાયેલા લોકોનો હિસ્સો",
  p4t: "હલનચલન", p4s: "ઊભા રહેલા લોકોનો હિસ્સો, 10 મિનિટના ગાળામાં",
  p5t: "દિવસવાર", p5s: "રૂમ પ્રમાણે કમ્પ્યુટર કામનો હિસ્સો, છેલ્લા 14 દિવસ",
  emptyToday: "આજે હજી કેમેરાનો ડેટા નથી.", buildsUp: "આજથી આગળ ડેટા ભેગો થશે.",
  time: "સમય", room: "રૂમ", day: "દિવસ", avg: "સરેરાશ", peak: "ટોચ", todaySuffix: "આજે",
  onDemand: "માંગ પર", noDataTag: "ડેટા નથી", failed: "નિષ્ફળ",
  noReports: "હજી કોઈ અહેવાલ નથી. ઓફિસ સમય (10:00–18:00) દરમિયાન દર કલાકે અહેવાલ આવે છે, અથવા \"હમણાં બનાવો\" દબાવો.",
  select: "એક અહેવાલ પસંદ કરો.", genDemand: "માંગ પર બનાવેલ", automatic: "આપોઆપ",
  avgPeople: "સરેરાશ લોકો", occupied: "ભરાયેલો", minObserved: "મિનિટ નિરીક્ષણ",
  peopleDuring: "આ અહેવાલ દરમિયાન દેખાતા લોકો (10 મિનિટના ગાળામાં)",
  writtenBy: "લખનાર:", fromEst: "કેમેરાના અંદાજો પરથી",
  caution: "કેમેરા આધારિત આંકડા ખોટા હોઈ શકે (લોકો છુપાયેલા કે કેમેરાની બહાર હોય, મુદ્રા કે પ્રવૃત્તિ ખોટી ઓળખાય). ચર્ચાની શરૂઆત તરીકે ઉપયોગ કરો, ક્યારેય કોઈ વ્યક્તિનું મૂલ્યાંકન કરવા માટે નહીં.",
  translating: "ગુજરાતી આવૃત્તિ તૈયાર થઈ રહી છે… (લગભગ 30 સેકન્ડ)",
  ask: "AI ને પૂછો", askDesc: "આજના કેમેરા ડેટા વિશે કંઈ પણ પૂછો. AI નોંધાયેલા આંકડા પરથી સામાન્ય રીતે 30 સેકન્ડમાં જવાબ આપે છે.",
  askPh: "દા.ત. આજે ટીમે ફોન પર કેટલો સમય વિતાવ્યો?", askBtn: "પૂછો",
  analysingData: "કેમેરા ડેટાનું વિશ્લેષણ થઈ રહ્યું છે…", noQ: "હજી કોઈ પ્રશ્ન નથી.", typeQ: "કૃપા કરીને પ્રશ્ન લખો.",
  newReady: "નવો AI અહેવાલ તૈયાર છે", slow: "અહેવાલમાં સામાન્ય કરતાં વધુ સમય લાગી રહ્યો છે", pcRunning: "શું PC ચાલુ છે?",
  askFail: "અહેવાલ માટે વિનંતી મોકલી શકાઈ નહીં", generating: "અહેવાલ બની રહ્યો છે…", takes: "આમાં લગભગ 20–60 સેકન્ડ લાગે છે.",
  noAnswer: "હજી જવાબ નથી", tryAgain: "શું PC ચાલુ છે? એક મિનિટ પછી ફરી પ્રયાસ કરો.", sendFail: "પ્રશ્ન મોકલી શકાયો નહીં",
};

export const STR = { en, gu };
export type Key = keyof typeof en;

const ACT_GU: Record<string, string> = {
  "computer work": "કમ્પ્યુટર પર કામ", phone: "ફોન", conversation: "વાતચીત",
  "eating / drinking": "ખાવું / પીવું", "reading / writing": "વાંચન / લેખન", "no task detected": "કોઈ કામ ઓળખાયું નથી",
};
export const actName = (lang: Lang, k: string) => (lang === "gu" ? ACT_GU[k] ?? k : k);

export const EXAMPLES: Record<Lang, string[]> = {
  en: ["How much time did the team spend on phones today?", "Which room had the most computer work this afternoon?",
    "When was the office busiest today?", "Did people take breaks around lunch?", "How did today compare with yesterday?"],
  gu: ["આજે ટીમે ફોન પર કેટલો સમય વિતાવ્યો?", "આજે બપોરે કયા રૂમમાં સૌથી વધુ કમ્પ્યુટર કામ થયું?",
    "આજે ઓફિસમાં સૌથી વધુ ભીડ ક્યારે હતી?", "શું લોકોએ બપોરના ભોજન સમયે વિરામ લીધો?", "આજનો દિવસ ગઈકાલની સરખામણીમાં કેવો રહ્યો?"],
};
