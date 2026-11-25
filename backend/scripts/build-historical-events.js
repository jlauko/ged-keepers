// Rebuilds backend/users/<tree>/GED/HistoricalEvents.json (the world-events strip on the timeline).
//   node scripts/build-historical-events.js [tree]        (default tree: lauko)
// It keeps the original hand-curated entries (adding importance/description) and appends the
// events below. Edit this file to add or correct events, then re-run it and commit the JSON.
//
// Fields: label, startYear, endYear, category, importance (1 = always shown, 2 = shown when
// zoomed in a little, 3 = only when zoomed in close), region, description (shown on hover).
// Categories: War, Leader (politics), Invention/Exploration, Economy, Disaster, Migration, Society.
// This is general history: do not put information about the family in it (the repo is public).
const fs = require("fs");
const path = require("path");

const tree = process.argv[2] || "lauko";
const file = path.join(__dirname, "..", "users", tree, "GED", "HistoricalEvents.json");

// Existing entries: importance and, where a note helps, a description. Anything not listed keeps importance 3.
const KEEP = {
  "Norman Conquest of England": [3, "Europe", "William of Normandy defeats King Harold at Hastings."],
  "First Crusade": [3, "Europe", ""],
  "Magna Carta signed": [3, "Europe", "English barons force King John to accept limits on royal power."],
  "Mongol invasion of Europe": [3, "Europe", ""],
  "Hundred Years' War begins": [3, "Europe", "Long war between England and France."],
  "Black Death in Europe": [2, "Europe", "Plague kills a third or more of Europe's people."],
  "Fall of Constantinople": [3, "Europe", ""],
  "Christopher Columbus discovers America": [2, "World", "Columbus's first voyage reaches the Caribbean, in 1492."],
  "Leonardo da Vinci paints The Last Supper": [3, "Europe", ""],
  "Martin Luther's 95 Theses": [2, "Europe", "Start of the Protestant Reformation."],
  "Industrial Revolution spreads": [2, "World", "Factories, steam power and railways change work and travel."],
  "American Revolution": [1, "US", "The thirteen colonies fight for independence from Britain; the war begins in 1775 and ends with the Treaty of Paris in 1783."],
  "French Revolution": [2, "Europe", ""],
  "Napoleon Bonaparte reigns": [2, "Europe", "Napoleon is emperor of the French from 1804 until 1814."],
  "War of 1812 (US/UK)": [3, "US", ""],
  "American Civil War": [1, "US", "The Union fights the Confederacy; about 620,000 soldiers die."],
  "Unification of Italy": [2, "Italy", "The Kingdom of Italy is proclaimed in 1861; Rome joins it in 1870."],
  "Unification of Germany": [2, "Europe", "The German Empire is proclaimed in 1871."],
  "Invention of telephone": [2, "World", "Alexander Graham Bell's telephone patent, 1876."],
  "Wright brothers' first powered flight": [1, "World", "On 17 December 1903 Orville and Wilbur Wright make the first powered, controlled airplane flights at Kitty Hawk, North Carolina."],
  "Wright Brother's first flight": [1, "World", "On 17 December 1903 Orville and Wilbur Wright make the first powered, controlled airplane flights at Kitty Hawk, North Carolina."],
  "World War I": [1, "World", "The Great War, 1914 to 1918; the United States enters in 1917."],
  "Russian Revolution": [2, "Europe", ""],
  "League of Nations founded": [3, "World", ""],
  "World War II": [1, "World", "Europe's war begins in 1939; the United States enters in December 1941."],
  "United Nations founded": [3, "World", ""],
  "Cold War begins": [2, "World", "The United States and the Soviet Union compete without a direct war."],
  "Moon Landing": [2, "World", "Apollo 11, 20 July 1969."],
  "Fall of Berlin Wall": [2, "Europe", "9 November 1989; the Iron Curtain falls soon after."],
  "American Bill of Rights": [3, "US", ""],
  "Louis XVI reigns": [3, "Europe", ""],
  "Berlin Conference (Africa colonization)": [3, "World", ""],
  "US Civil Rights Movement": [2, "US", ""],
  "French Revolution of 1848": [3, "Europe", ""],
  "Spanish Civil War": [3, "Europe", ""],
  "American Constitution ratified": [3, "US", ""],
  "Declaration of Independence": [3, "US", "4 July 1776."],
  "Invention of lightbulb (Edison)": [2, "World", "Thomas Edison's practical electric light, 1879."],
  "The Great Famine - Ireland": [1, "Ireland", "Potato blight; about a million die and about a million emigrate between 1845 and 1852."],
  "Discovery of penicillin": [3, "World", ""],
};
const RELABEL = {
  "Wright Brother's first flight": "Wright brothers' first powered flight",
  "American Revolution": "American Revolution",
};
const RECATEGORY = { "Black Death in Europe": "Disaster", "The Great Famine - Ireland": "Disaster" };
const RESTART = { "American Revolution": 1775 };

// Short names for the strip (the full label is shown in the hover tooltip).
const SHORT = {
  "Christopher Columbus discovers America": "Columbus",
  "Leonardo da Vinci paints The Last Supper": "The Last Supper",
  "Industrial Revolution spreads": "Industrial Revolution",
  "The Great Famine - Ireland": "Irish Famine",
  "Invention of telephone": "Telephone",
  "Invention of lightbulb (Edison)": "Light bulb",
  "Wright brothers' first powered flight": "Wright brothers fly",
  "Berlin Conference (Africa colonization)": "Berlin Conference",
  "Fall of Berlin Wall": "Berlin Wall falls",
  "Declaration of Independence": "Declaration of Independence",
  "American Constitution ratified": "Constitution ratified",
  "Mayflower and Plymouth Colony": "Mayflower",
  "New Netherland (Dutch) colony": "New Netherland",
  "Palatine Germans come to New York": "Palatines to New York",
  "Castle Garden immigrant depot": "Castle Garden",
  "Garibaldi's campaign in southern Italy": "Garibaldi in Italy",
  "Panic of 1873 and Long Depression": "Long Depression",
  "Mass emigration from Italy": "Italian emigration",
  "Benz builds the first practical automobile": "First automobile",
  "Ellis Island immigration station": "Ellis Island",
  "Marconi's first transatlantic radio signal": "Transatlantic radio",
  "United States enters World War I": "US enters WWI",
  "Influenza pandemic ('Spanish flu')": "1918 flu pandemic",
  "Austria-Hungary dissolves; Czechoslovakia founded": "Czechoslovakia founded",
  "Women win the vote (19th Amendment)": "Women's suffrage",
  "Irish War of Independence and the Free State": "Irish independence",
  "Attack on Pearl Harbor": "Pearl Harbor",
  "United States in World War II": "US in WWII",
  "Atomic bombs on Hiroshima and Nagasaki": "Atomic bombs",
  "Communist takeover in Czechoslovakia": "Communist coup",
  "President Kennedy assassinated": "JFK assassinated",
  "World Wide Web opens to the public": "World Wide Web",
  "Slovakia becomes independent": "Slovak independence",
  "Transcontinental Railroad completed": "Transcontinental railroad",
  "Hundred Years' War begins": "Hundred Years' War",
  "Hungarian Revolution": "Hungarian Revolution",
  "Austro-Hungarian Compromise": "Austro-Hungarian Compromise",
};

// label, start, end, category, importance, region, description
const NEW = [
  // Colonial America
  ["Jamestown founded", 1607, 1607, "Migration", 2, "US", "First lasting English settlement in North America."],
  ["Thirty Years' War", 1618, 1648, "War", 2, "Europe", "War across the German lands that devastates the Rhine and Palatinate."],
  ["Mayflower and Plymouth Colony", 1620, 1620, "Migration", 2, "US", "English Separatists settle at Plymouth, Massachusetts."],
  ["New Netherland (Dutch) colony", 1624, 1664, "Migration", 2, "US", "Dutch settlement of the Hudson valley and New Amsterdam, until the English take it in 1664."],
  ["King Philip's War", 1675, 1676, "War", 3, "US", "War between New England colonists and Native peoples."],
  ["Salem witch trials", 1692, 1693, "Society", 3, "US", "Witchcraft trials in Massachusetts."],
  ["Palatine Germans come to New York", 1709, 1710, "Migration", 2, "US", "Thousands of German Palatines leave the Rhineland for New York and the Hudson and Mohawk valleys."],
  ["French and Indian War", 1754, 1763, "War", 2, "US", "Britain and France fight for North America; Britain wins Canada."],
  // 1800s America
  ["Louisiana Purchase", 1803, 1803, "Leader", 3, "US", "The United States doubles in size."],
  ["Erie Canal built", 1817, 1825, "Invention/Exploration", 2, "US", "The canal opens in 1825 and links the Hudson River to Lake Erie; towns like Clyde, Lyons and Newark grow along it."],
  ["Telegraph first message", 1844, 1844, "Invention/Exploration", 3, "US", "Samuel Morse's 'What hath God wrought' from Washington to Baltimore."],
  ["Mexican–American War", 1846, 1848, "War", 3, "US", ""],
  ["California Gold Rush", 1848, 1855, "Migration", 3, "US", ""],
  ["Hungarian Revolution", 1848, 1849, "War", 2, "Central Europe", "Revolt against Habsburg rule, fought partly in what is now Slovakia."],
  ["Castle Garden immigrant depot", 1855, 1890, "Migration", 2, "US", "New York's immigration station before Ellis Island."],
  ["Garibaldi's campaign in southern Italy", 1860, 1860, "War", 2, "Italy", "Garibaldi's volunteers cross Sicily and Calabria; the Kingdom of the Two Sicilies, which included Calabria, falls."],
  ["Emancipation Proclamation", 1863, 1863, "Leader", 2, "US", "Lincoln declares enslaved people in rebel states free."],
  ["Lincoln assassinated", 1865, 1865, "Leader", 3, "US", ""],
  ["Reconstruction", 1865, 1877, "Society", 2, "US", ""],
  ["Austro-Hungarian Compromise", 1867, 1867, "Leader", 2, "Central Europe", "The Habsburg empire becomes Austria-Hungary; Slovakia is ruled from Budapest."],
  ["Transcontinental Railroad completed", 1869, 1869, "Invention/Exploration", 2, "US", "The railroad links the east and west coasts."],
  ["Panic of 1873 and Long Depression", 1873, 1879, "Economy", 3, "US", "A long economic downturn begins."],
  ["Land War in Ireland", 1879, 1882, "Society", 3, "Ireland", "Tenant farmers organise against rents and evictions."],
  ["Mass emigration from Italy", 1880, 1914, "Migration", 2, "Italy", "Millions leave southern Italy, many for the United States and Argentina."],
  ["Benz builds the first practical automobile", 1885, 1886, "Invention/Exploration", 3, "World", ""],
  ["Ellis Island immigration station", 1892, 1954, "Migration", 1, "US", "Most immigrants from Europe arrive in New York through Ellis Island; about 12 million pass through."],
  ["Panic of 1893", 1893, 1897, "Economy", 3, "US", ""],
  ["Spanish–American War", 1898, 1898, "War", 2, "US", ""],
  // 1900s
  ["Marconi's first transatlantic radio signal", 1901, 1901, "Invention/Exploration", 3, "World", ""],
  ["Ford Model T", 1908, 1927, "Invention/Exploration", 2, "US", "The first car most families can afford."],
  ["Titanic sinks", 1912, 1912, "Disaster", 2, "World", "Hundreds of emigrants on board; about 1,500 die."],
  ["United States enters World War I", 1917, 1918, "War", 2, "US", ""],
  ["Easter Rising", 1916, 1916, "War", 3, "Ireland", ""],
  ["Influenza pandemic ('Spanish flu')", 1918, 1919, "Disaster", 1, "World", "Kills tens of millions worldwide, about 675,000 in the United States."],
  ["Austria-Hungary dissolves; Czechoslovakia founded", 1918, 1918, "Leader", 2, "Central Europe", "Slovakia becomes part of Czechoslovakia."],
  ["Women win the vote (19th Amendment)", 1920, 1920, "Society", 2, "US", ""],
  ["Prohibition", 1920, 1933, "Economy", 2, "US", ""],
  ["Irish War of Independence and the Free State", 1919, 1922, "War", 3, "Ireland", ""],
  ["US immigration quotas", 1921, 1924, "Migration", 2, "US", "Quota laws sharply limit immigration from southern and eastern Europe."],
  ["Fascist Italy", 1922, 1943, "Leader", 2, "Italy", "Mussolini rules after the March on Rome."],
  ["Stock market crash", 1929, 1929, "Economy", 2, "US", "October 1929."],
  ["Great Depression", 1929, 1939, "Economy", 1, "US", "Banks fail and unemployment reaches about a quarter of the workforce at its worst, in 1933."],
  ["Dust Bowl", 1930, 1936, "Disaster", 3, "US", ""],
  ["New Deal", 1933, 1939, "Economy", 2, "US", "Federal work relief, Social Security and the CCC."],
  ["Nazi Germany", 1933, 1945, "Leader", 2, "Europe", ""],
  ["Munich Agreement", 1938, 1938, "Leader", 3, "Central Europe", "Czechoslovakia is dismembered."],
  ["First Slovak Republic", 1939, 1945, "Leader", 3, "Central Europe", "Slovak state allied to Nazi Germany."],
  ["Attack on Pearl Harbor", 1941, 1941, "War", 2, "US", "7 December 1941; the US enters World War II."],
  ["United States in World War II", 1941, 1945, "War", 2, "US", ""],
  ["D-Day", 1944, 1944, "War", 3, "Europe", ""],
  ["Atomic bombs on Hiroshima and Nagasaki", 1945, 1945, "War", 3, "World", ""],
  ["Transistor invented", 1947, 1947, "Invention/Exploration", 3, "World", ""],
  ["Communist takeover in Czechoslovakia", 1948, 1948, "Leader", 3, "Central Europe", ""],
  ["Korean War", 1950, 1953, "War", 2, "World", ""],
  ["Polio vaccine", 1955, 1955, "Invention/Exploration", 3, "US", ""],
  ["Vietnam War", 1955, 1975, "War", 1, "World", "American combat forces serve there from 1965 to 1973."],
  ["Sputnik launched", 1957, 1957, "Invention/Exploration", 3, "World", "The space age begins."],
  ["President Kennedy assassinated", 1963, 1963, "Leader", 2, "US", "22 November 1963."],
  ["Prague Spring crushed", 1968, 1968, "War", 3, "Central Europe", ""],
  ["Watergate scandal", 1972, 1974, "Leader", 3, "US", ""],
  ["Velvet Revolution", 1989, 1989, "Leader", 2, "Central Europe", "Communist rule ends in Czechoslovakia."],
  ["Gulf War", 1990, 1991, "War", 3, "World", ""],
  ["World Wide Web opens to the public", 1991, 1991, "Invention/Exploration", 2, "World", ""],
  ["Slovakia becomes independent", 1993, 1993, "Leader", 2, "Central Europe", ""],
  ["September 11 attacks", 2001, 2001, "War", 1, "US", "Terrorist attacks on New York and Washington; about 3,000 die."],
  ["War in Afghanistan", 2001, 2021, "War", 2, "World", ""],
  ["Iraq War", 2003, 2011, "War", 2, "World", ""],
  ["Great Recession", 2007, 2009, "Economy", 2, "US", ""],
  ["COVID-19 pandemic", 2020, 2023, "Disaster", 1, "World", ""],
];

let existing = [];
if (fs.existsSync(file)) existing = JSON.parse(fs.readFileSync(file, "utf8"));
// The tables above are authoritative, and the script can be re-run on its own output: an entry already in the
// file keeps its fields unless a table above says otherwise.
const byLabel = new Map();
for (const e of existing) {
  const label = RELABEL[e.label] || e.label;
  const k = KEEP[e.label] || KEEP[label] ||
    (Number.isInteger(e.importance) ? [e.importance, e.region || "World", e.description || ""] : [3, "World", ""]);
  const o = {
    label,
    startYear: RESTART[e.label] || RESTART[label] || e.startYear,
    endYear: e.endYear,
    category: RECATEGORY[e.label] || RECATEGORY[label] || e.category,
    importance: k[0],
    region: k[1],
    description: k[2],
  };
  if (SHORT[label]) o.short = SHORT[label];
  byLabel.set(label, o);
}
for (const [label, startYear, endYear, category, importance, region, description] of NEW) {
  const o = { label, startYear, endYear, category, importance, region, description };
  if (SHORT[label]) o.short = SHORT[label];
  byLabel.set(label, o);
}
const all = [...byLabel.values()].sort((a, b) => a.startYear - b.startYear || a.endYear - b.endYear || a.label.localeCompare(b.label));
const lines = all.map((e) => "  " + JSON.stringify(e));
fs.writeFileSync(file, "[\n" + lines.join(",\n") + "\n]\n");
console.log("wrote", all.length, "events to", file);
