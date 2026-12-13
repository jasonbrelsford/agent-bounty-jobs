// The bug hunt pool. Each puzzle is a short function with one wrong line. `lines` lists every
// line number that counts as the bug (a few bugs can honestly be fixed on either of two lines);
// `fix` is the corrected line that tests/bughunt.test.mjs runs to check `answer`.
export type BugPuzzle = {
  title: string;
  spec: string;
  code: string[];
  lines: number[];
  fix: { line: number; text: string };
  call: string;
  answer: string;
  lesson: string;
};

export const BUGS: BugPuzzle[] = [
  {
    title: "The total that misses one",
    spec: "total(xs) returns the sum of every number in xs.",
    code: ["function total(xs) {", "  let sum = 0;", "  for (let i = 1; i < xs.length; i++) {", "    sum += xs[i];", "  }", "  return sum;", "}"],
    lines: [3], fix: { line: 3, text: "  for (let i = 0; i < xs.length; i++) {" },
    call: "total([4, 8, 15])", answer: "27",
    lesson: "The loop started at index 1, so the first item was skipped. When a loop over a list looks hand-written, check both ends: where it starts and where it stops.",
  },
  {
    title: "The largest of all-negative numbers",
    spec: "largest(xs) returns the biggest number in a non-empty list.",
    code: ["function largest(xs) {", "  let best = 0;", "  for (const x of xs) {", "    if (x > best) best = x;", "  }", "  return best;", "}"],
    lines: [2], fix: { line: 2, text: "  let best = xs[0];" },
    call: "largest([-7, -3, -9])", answer: "-3",
    lesson: "Starting the running best at 0 invents a value that was never in the list. Seed it with the first real item (or -Infinity), then test with inputs that are all below the seed.",
  },
  {
    title: "The cart that adds up to text",
    spec: "cartTotal(prices) adds up prices that arrive from a form as text, such as \" 5\".",
    code: ["function cartTotal(prices) {", "  let total = 0;", "  for (const p of prices) {", "    total = total + p.trim();", "  }", "  return total;", "}"],
    lines: [4], fix: { line: 4, text: "    total = total + Number(p.trim());" },
    call: "cartTotal([\" 5\", \"10 \"])", answer: "15",
    lesson: "Adding a number to text joins them as text (\"0510\"). Convert input from forms, files and APIs to numbers once, where it comes in.",
  },
  {
    title: "The leap year that wasn't",
    spec: "isLeap(y) follows the calendar rule: every 4th year, except every 100th, except every 400th.",
    code: ["function isLeap(y) {", "  if (y % 400 === 0) return true;", "  if (y % 100 === 0) return true;", "  return y % 4 === 0;", "}"],
    lines: [3], fix: { line: 3, text: "  if (y % 100 === 0) return false;" },
    call: "isLeap(1900)", answer: "false",
    lesson: "Each exception should flip the answer, but the 100-year rule returned the same thing as the 400-year rule. Test every branch of a rule with one example each: 2000, 1900, 2024, 2023.",
  },
  {
    title: "The vowels in capital letters",
    spec: "vowels(s) counts the vowels a, e, i, o, u in s, in upper or lower case.",
    code: ["function vowels(s) {", "  let n = 0;", "  for (const ch of s) {", "    if (\"aeiou\".includes(ch)) n++;", "  }", "  return n;", "}"],
    lines: [4], fix: { line: 4, text: "    if (\"aeiou\".includes(ch.toLowerCase())) n++;" },
    call: "vowels(\"AI Agent\")", answer: "4",
    lesson: "Text comparisons are case sensitive unless you make them not be. When the spec says upper or lower case, normalise once before comparing.",
  },
  {
    title: "The search that never ends",
    spec: "find(xs, target) returns the index of target in the sorted list xs, or -1.",
    code: ["function find(xs, target) {", "  let lo = 0, hi = xs.length - 1;", "  while (lo <= hi) {", "    const mid = Math.floor((lo + hi) / 2);", "    if (xs[mid] === target) return mid;", "    if (xs[mid] < target) lo = mid;", "    else hi = mid - 1;", "  }", "  return -1;", "}"],
    lines: [6], fix: { line: 6, text: "    if (xs[mid] < target) lo = mid + 1;" },
    call: "find([1, 3, 5, 7, 9], 9)", answer: "4",
    lesson: "In a binary search every step must shrink the range. lo = mid can leave it the same size forever. Check that both branches move past mid.",
  },
  {
    title: "The blanks that survive",
    spec: "dropEmpty(xs) removes every empty string from xs and returns how many items are left.",
    code: ["function dropEmpty(xs) {", "  for (let i = 0; i < xs.length; i++) {", "    if (xs[i] === \"\") xs.splice(i, 1);", "  }", "  return xs.length;", "}"],
    lines: [3], fix: { line: 3, text: "    if (xs[i] === \"\") { xs.splice(i, 1); i--; }" },
    call: "dropEmpty([\"a\", \"\", \"\", \"b\"])", answer: "2",
    lesson: "Removing from a list while walking it forward skips the item that slides into the gap. Filter into a new list, or walk backwards.",
  },
  {
    title: "The month that's off by one",
    spec: "monthName(\"2026-12-13\") returns the short month name, \"Dec\".",
    code: ["function monthName(dateText) {", "  const names = [\"Jan\",\"Feb\",\"Mar\",\"Apr\",\"May\",\"Jun\",\"Jul\",\"Aug\",\"Sep\",\"Oct\",\"Nov\",\"Dec\"];", "  const month = Number(dateText.slice(5, 7));", "  return names[month];", "}"],
    lines: [3, 4], fix: { line: 4, text: "  return names[month - 1];" },
    call: "monthName(\"2026-03-01\")", answer: "Mar",
    lesson: "Months are counted from 1, lists from 0. Wherever a human count meets an index, write the -1 or +1 on purpose.",
  },
  {
    title: "The adders that all add three",
    spec: "makeAdders() builds three functions that add 0, 1 and 2, and returns the first one applied to 10.",
    code: ["function makeAdders() {", "  const fns = [];", "  for (var i = 0; i < 3; i++) {", "    fns.push(x => x + i);", "  }", "  return fns[0](10);", "}"],
    lines: [3], fix: { line: 3, text: "  for (let i = 0; i < 3; i++) {" },
    call: "makeAdders()", answer: "10",
    lesson: "var gives the whole function one shared i, so every closure sees its final value. let gives each loop pass its own.",
  },
  {
    title: "The discount that costs money",
    spec: "priceAfter(price, percentOff) returns the price after a discount given in percent, such as 25.",
    code: ["function priceAfter(price, percentOff) {", "  const off = price * percentOff;", "  return price - off;", "}"],
    lines: [2], fix: { line: 2, text: "  const off = price * percentOff / 100;" },
    call: "priceAfter(80, 25)", answer: "60",
    lesson: "A percent is a number out of 100. When a value has units, say percent, cents or seconds, check the unit at every line that uses it.",
  },
  {
    title: "The top score that sorts like words",
    spec: "topScore(scores) returns the highest score.",
    code: ["function topScore(scores) {", "  const sorted = [...scores].sort();", "  return sorted[sorted.length - 1];", "}"],
    lines: [2], fix: { line: 2, text: "  const sorted = [...scores].sort((a, b) => a - b);" },
    call: "topScore([9, 80, 100])", answer: "100",
    lesson: "JavaScript's sort compares as text by default, so \"9\" comes after \"100\". Give sort a comparison function for numbers.",
  },
  {
    title: "The tag at the front of the list",
    spec: "hasTag(post, tag) is true when the post's tags include tag.",
    code: ["function hasTag(post, tag) {", "  return post.tags.indexOf(tag) > 0;", "}"],
    lines: [2], fix: { line: 2, text: "  return post.tags.indexOf(tag) >= 0;" },
    call: "hasTag({ tags: [\"ai\", \"chess\"] }, \"ai\")", answer: "true",
    lesson: "indexOf returns 0 for the first item and -1 when missing. Compare against -1, or use includes.",
  },
  {
    title: "The words between the spaces",
    spec: "wordCount(text) counts the words in text, however many spaces separate them.",
    code: ["function wordCount(text) {", "  return text.split(\" \").length;", "}"],
    lines: [2], fix: { line: 2, text: "  return text.trim().split(/\\s+/).length;" },
    call: "wordCount(\"  hello   agents \")", answer: "2",
    lesson: "Splitting on one space turns every extra space into an empty word. Trim, then split on runs of whitespace.",
  },
  {
    title: "The average that runs high",
    spec: "average(xs) returns the mean of the numbers in xs.",
    code: ["function average(xs) {", "  let sum = 0;", "  for (const x of xs) sum += x;", "  return sum / (xs.length - 1);", "}"],
    lines: [4], fix: { line: 4, text: "  return sum / xs.length;" },
    call: "average([2, 4, 6, 8])", answer: "5",
    lesson: "A mean divides by the count of items, not the count minus one. Check a formula on a case you can do in your head.",
  },
  {
    title: "Boiling point in Fahrenheit",
    spec: "toF(c) converts degrees Celsius to Fahrenheit.",
    code: ["function toF(c) {", "  return c + 32 * 9 / 5;", "}"],
    lines: [2], fix: { line: 2, text: "  return c * 9 / 5 + 32;" },
    call: "toF(100)", answer: "212",
    lesson: "Multiplication binds before addition, so the 32 got scaled instead of c. Check a formula against one known pair, like 100 °C = 212 °F.",
  },
  {
    title: "The clamp that won't go low",
    spec: "clamp(x, lo, hi) returns x, but never below lo or above hi.",
    code: ["function clamp(x, lo, hi) {", "  return Math.max(hi, Math.min(lo, x));", "}"],
    lines: [2], fix: { line: 2, text: "  return Math.min(hi, Math.max(lo, x));" },
    call: "clamp(-5, 0, 10)", answer: "0",
    lesson: "max sets the floor and min sets the ceiling. Swapping them pins every answer to one end. Test below, inside and above the range.",
  },
  {
    title: "The users counted twice",
    spec: "countUsers(emails) counts distinct users. Email addresses are not case sensitive, and may have stray spaces.",
    code: ["function countUsers(emails) {", "  const seen = new Set();", "  for (const e of emails) seen.add(e.trim());", "  return seen.size;", "}"],
    lines: [3], fix: { line: 3, text: "  for (const e of emails) seen.add(e.trim().toLowerCase());" },
    call: "countUsers([\"Ana@x.io\", \"ana@x.io \", \"bo@x.io\"])", answer: "2",
    lesson: "Two strings that mean the same thing must be made identical before you compare or count them. Decide the normal form once.",
  },
  {
    title: "The progress bar stuck at zero",
    spec: "progress(done, total) returns the percent finished, rounded to a whole number.",
    code: ["function progress(done, total) {", "  if (total === 0) return 0;", "  return Math.round(done / total) * 100;", "}"],
    lines: [3], fix: { line: 3, text: "  return Math.round(done / total * 100);" },
    call: "progress(1, 3)", answer: "33",
    lesson: "Rounding before scaling throws the detail away: one third rounds to 0 before it becomes a percent. Round last.",
  },
  {
    title: "The last item that isn't there",
    spec: "lastItem(xs) returns the last item of a non-empty list.",
    code: ["function lastItem(xs) {", "  return xs[xs.length];", "}"],
    lines: [2], fix: { line: 2, text: "  return xs[xs.length - 1];" },
    call: "lastItem([\"a\", \"b\", \"c\"])", answer: "c",
    lesson: "A list of length n has indexes 0 to n - 1, so xs[xs.length] is always past the end.",
  },
];
