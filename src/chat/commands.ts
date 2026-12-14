/** The bot's fixed commands in one place: help text, "/" menu and slash aliases (spec v9 H1-H3). */
export interface Command {
  /** Telegram "/" menu name (a-z), when the command has one. */
  slash?: string;
  /** What a slash command stands for, as if typed in Hebrew. */
  word?: string;
  /** Short description for the "/" menu. */
  menu?: string;
  /** A message that runs it with no model call; checked by the tests. */
  example?: string;
  /** The help line (examples in quotes). */
  help: string;
}

export interface Group { title: string; commands: Command[] }

export const HELP_WORDS = /^(?:עזרה|\?|מה אפשר(?: לעשות)?\??|\/(?:help|start)(?:@\w+)?)$/;

export function commandGroups(year: string): Group[] {
  return [
    { title: "🧾 הוצאות והכנסות", commands: [
      { help: "מזומן, ביט או פייבוקס: \"קפה 18\", \"דלק 320 אתמול\", \"קיבלתי 200 בביט\"" },
      { help: "תיקון: \"הקפה זה 22\", או ✏️ מתחת לשורה; העברה לשורה אחרת: \"ה-75 מאתמול זה מאפיה\"" },
      { help: "שם בלוק וסכום (\"דיור 7200\") שואל אם זו הוצאה או תקציב", example: "דיור 7200" },
    ] },
    { title: "❓ שאלות ופירוט", commands: [
      { help: `"כמה הוצאנו על מסעדות בנובמבר?", "כמה על מסעדות לאורך ${year}?", "מה המאזן שלנו?", "כמה חסכנו השנה?"` },
      { slash: "detail", menu: "פירוט חיובים של שורה או בלוק", help: "\"פירוט מסעדות נובמבר\": כל חיוב בחודש; \"פירוט רכב ותחבורה\": חודש אחרי חודש השנה", example: "פירוט פנאי ובילויים" },
      { slash: "dashboard", word: "דשבורד", menu: "דשבורד: שנה, חודש, תקציב ומגמות", help: "\"דשבורד\" (או כפתור 📊 ליד שורת ההודעה): השנה, החודש, התקציב והמגמות במסך אחד", example: "דשבורד" },
    ] },
    { title: "🎯 תקציב", commands: [
      { slash: "budget", word: "תקציב", menu: "השוואה לתקציב של החודש שנסגר", help: "\"תקציב\" לחודש שנסגר, \"תקציב אוקטובר\" לחודש אחר", example: "תקציב" },
      { help: "לקבוע: \"תקציב סופר 3000\", \"יעד חיסכון 2000\", \"הכנסה צפויה 26000\"" },
      { slash: "budgets", word: "תקציבים", menu: "כל התקציבים וכמה נשאר לחלוקה", help: "\"תקציבים\": הרשימה וכמה נשאר לחלוקה", example: "תקציבים" },
    ] },
    { title: "🗓️ חודש וקבצים", commands: [
      { help: "שלחו כאן את קבצי האשראי והבנק של החודש שנגמר, ואז ▶; העותק לבדיקה מגיע כקובץ, ✓ מכניס אותו לגיליון" },
      { slash: "questions", word: "שאלות", menu: "השאלות הפתוחות שלי", help: "\"שאלות\": השאלות הפתוחות שלי", example: "שאלות" },
    ] },
    { title: "📅 שנה", commands: [
      { slash: "compare", word: "השוואה שנתית", menu: "השוואה מול השנה הקודמת", help: `"השוואה שנתית" או "השוואה ${year}" מול השנה הקודמת`, example: "השוואה שנתית" },
      { help: "אחרי ✓ על דצמבר: 📗 יוצר את הקובץ של השנה הבאה" },
    ] },
    { title: "⚙️ חוקים", commands: [
      { slash: "rules", word: "חוקים", menu: "חוקי הסיווג", help: "\"חוקים\" (או \"חוקים זארה\" לחיפוש), ❌ מכבה חוק", example: "חוקים" },
      { slash: "newrule", word: "חוק חדש", menu: "חוק סיווג חדש", help: "\"חוק חדש\" כדי להוסיף", example: "חוק חדש" },
    ] },
    { title: "ℹ️ עזרה", commands: [
      { slash: "help", menu: "מה אפשר לעשות", help: "\"עזרה\", \"?\" או \"מה אפשר\": ההודעה הזאת", example: "עזרה" },
    ] },
  ];
}

export function helpText(year: string): string {
  return ["אפשר לכתוב לי:", ...commandGroups(year).flatMap((g) => ["", g.title, ...g.commands.map((c) => `• ${c.help}`)])].join("\n");
}

/** Telegram's "/" menu. */
export const menuCommands = (year: string) =>
  commandGroups(year).flatMap((g) => g.commands).flatMap((c) => (c.slash && c.menu ? [{ command: c.slash, description: c.menu }] : []));

/** "/budget" or "/budget@SomeBot" → "תקציב"; "/detail" with no words → null (the caller explains it); else the text. */
export function fromSlash(text: string, year: string): string | null {
  const m = /^\/([a-z]+)(?:@\w+)?(?:\s+(.*))?$/.exec(text.trim());
  if (!m) return text;
  const c = commandGroups(year).flatMap((g) => g.commands).find((x) => x.slash === m[1]);
  if (!c) return text;
  if (m[1] === "help") return "עזרה";
  if (m[1] === "detail") return m[2] ? `פירוט ${m[2]}` : null;
  return m[2] ? `${c.word} ${m[2]}` : c.word ?? text;
}
