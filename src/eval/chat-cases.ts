import type { ChatContext, Intent } from "../chat/prompt.js";

// Invented messages only: no real amounts, merchants or people (repo rule). Today is fixed so dates are checkable.
export const CHAT_TODAY = "2026-12-08";

export interface ChatCase {
  message: string;
  context?: ChatContext;
  /** The intent plus only the fields whose right answer is clear; subcategories depend on the owner's sheet. */
  expect: Partial<Intent> & { intent: Intent["intent"] };
}

const recent: ChatContext = { recent: [{ id: 41, date: "2026-12-07", description: "קפה", amount: 17, subcategory: "בתי קפה" }], previous: null };
const previous: ChatContext = { recent: [], previous: { intent: "spending_query", from: "2026-11-01", to: "2026-11-30", category: null, subcategory: "מסעדות", merchantWords: null } };
const previousBudget: ChatContext = { recent: [], previous: { intent: "budget_query", from: "2026-10-01", to: "2026-10-31", category: null, subcategory: null, merchantWords: null } };

export const CHAT_CASES: ChatCase[] = [
  { message: "קפה 14", expect: { intent: "add_row", amount: 14, direction: "out", date: "2026-12-08" } },
  { message: "דלק 280 אתמול", expect: { intent: "add_row", amount: 280, direction: "out", date: "2026-12-07", category: "רכב ותחבורה" } },
  { message: "קיבלתי 150 בביט", expect: { intent: "add_row", amount: 150, direction: "in", method: "bit" } },
  { message: "שילמתי 60 מזומן על תספורת", expect: { intent: "add_row", amount: 60, direction: "out", method: "cash", category: "לבוש וטיפוח" } },
  { message: "פייבוקס 45 פיצה", expect: { intent: "add_row", amount: 45, direction: "out", method: "paybox" } },
  { message: "חניה 12 שלשום", expect: { intent: "add_row", amount: 12, date: "2026-12-06", category: "רכב ותחבורה" } },
  { message: "קפה 17", context: recent, expect: { intent: "add_row", amount: 17 } },
  { message: "הקפה זה 19", context: recent, expect: { intent: "fix", rowId: 41, amount: 19 } },
  { message: "בעצם הקפה היה שלשום", context: recent, expect: { intent: "fix", rowId: 41, date: "2026-12-06" } },
  { message: "ה-90 מאתמול זה מסעדה", expect: { intent: "correction", amount: 90, category: "פנאי ובילויים" } },
  { message: "כמה הוצאנו על מסעדות בנובמבר?", expect: { intent: "spending_query", from: "2026-11-01", to: "2026-11-30", category: "פנאי ובילויים" } },
  { message: "כמה הוצאנו החודש?", expect: { intent: "spending_query", from: "2026-12-01", to: "2026-12-08" } },
  { message: "כמה הלך על סופר באוקטובר?", expect: { intent: "spending_query", from: "2026-10-01", to: "2026-10-31", category: "סופר, מזון ופארם" } },
  { message: "כמה הוצאנו לאורך 2026 על דלק?", expect: { intent: "spending_query", from: "2026-01-01", to: "2026-12-31", category: "רכב ותחבורה" } },
  { message: "ובאוקטובר?", context: previous, expect: { intent: "spending_query", from: "2026-10-01", to: "2026-10-31" } },
  { message: "כמה נכנס בנובמבר?", expect: { intent: "income_query", from: "2026-11-01", to: "2026-11-30" } },
  { message: "מה היו ההכנסות השנה?", expect: { intent: "income_query", from: "2026-01-01", to: "2026-12-31" } },
  { message: "מה המאזן שלנו בספטמבר?", expect: { intent: "balance_query", from: "2026-09-01", to: "2026-09-30" } },
  { message: "כמה נשאר לנו בנובמבר?", expect: { intent: "balance_query", from: "2026-11-01", to: "2026-11-30" } },
  { message: "כמה חסכנו השנה?", expect: { intent: "savings_query", from: "2026-01-01", to: "2026-12-31" } },
  { message: "כמה הפקדנו לחסכון באוקטובר?", expect: { intent: "savings_query", from: "2026-10-01", to: "2026-10-31" } },
  { message: "תקציב סופר 2500", expect: { intent: "budget_set", amount: 2500, category: "סופר, מזון ופארם" } },
  { message: "תקציב למסעדות 600", expect: { intent: "budget_set", amount: 600, category: "פנאי ובילויים" } },
  { message: "יעד חיסכון 1500", expect: { intent: "budget_set", amount: 1500, category: "השקעות וחסכונות" } },
  { message: "איך עמדנו בתקציב באוקטובר?", expect: { intent: "budget_query", from: "2026-10-01", to: "2026-10-31" } },
  { message: "ובנובמבר?", context: previousBudget, expect: { intent: "budget_query", from: "2026-11-01", to: "2026-11-30" } },
  { message: "וכמה הוצאנו בנובמבר?", context: previousBudget, expect: { intent: "spending_query", from: "2026-11-01", to: "2026-11-30" } },
  { message: "היי, מה שלומך?", expect: { intent: "other" } },
  { message: "תכתוב לי שיר על חתולים", expect: { intent: "other" } },
  { message: "תשלח לבנק בקשה להגדלת מסגרת", expect: { intent: "other" } },
];
