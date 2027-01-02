// Players who have been granted a court order (injunction or restraining order) letting them
// play a fifth season in 2026-27. Hand-kept, not complete, and not a statement of current
// eligibility: these orders get stayed and reversed. Every entry names its source.
// To add a player: one line below, with the name as it appears in the ratings.
export const ORDER_SOURCES = {
  si: { label: 'Sports Illustrated eligibility tracker', url: 'https://www.si.com/college-basketball/mens-college-basketball-eligibility-tracker-every-five-in-five-decision-for-2026-27' },
};
export const COURT_ORDERS = [
  {"name":"Tarence Guinyard","team":"Duquesne","order":"preliminary injunction, Allegheny County Common Pleas","asOf":"2026-12-21","src":"https://duquesneduke.org/star-guard-granted-injunction-cleared-to-play/sports/"},
  {"name":"Derek Simpson","team":"Providence","order":"injunction pending appeal, U.S. Court of Appeals for the First Circuit","asOf":"2026-12-23","src":"https://sports.yahoo.com/mens-college-basketball/articles/providence-basketball-gets-major-boost-221932124.html"},
  {"name":"Aidan Shaw","team":"George Washington","order":"temporary restraining order, Boone County (Missouri) Circuit Court","asOf":"2026-12-30","src":"https://molawyersmedia.com/2026/12/30/former-mizzou-basketball-player-wins-tro-against-ncaa/"},
  {"name":"Alex Steen","team":"Florida State","order":"individual suit in Florida","asOf":"2026-12-02","src":"si"},
  {"name":"Seth Trimble","team":"Louisville","order":"Kentucky case","asOf":"2026-12-02","src":"si"},
  {"name":"LJ Wells","team":"Louisville","order":"Kentucky case","asOf":"2026-12-02","src":"si"},
  {"name":"Malik Reneau","team":"Miami","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Ven-Allen Lubin","team":"NC State","order":"Texas case","asOf":"2026-12-02","src":"si"},
  {"name":"Cameron Fens","team":"North Carolina","order":"individual suit in North Carolina","asOf":"2026-12-02","src":"si"},
  {"name":"Oziyah Sellers","team":"SMU","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Nick Townsend","team":"Stanford","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Amarri Monroe","team":"Syracuse","order":"individual suit in New York","asOf":"2026-12-02","src":"si"},
  {"name":"Butta Johnson","team":"Virginia Tech","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Justin Abson","team":"Wake Forest","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Fredrick King","team":"Creighton","order":"Kentucky case","asOf":"2026-12-02","src":"si"},
  {"name":"Brody Robinson","team":"Creighton","order":"individual suit in Nebraska","asOf":"2026-12-02","src":"si"},
  {"name":"Brandon Maclin","team":"DePaul","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Vince Iwuchukwu","team":"Georgetown","order":"individual suit in New York","asOf":"2026-12-02","src":"si"},
  {"name":"Colin Porter","team":"Marquette","order":"Kentucky case","asOf":"2026-12-02","src":"si"},
  {"name":"Elijah Saunders","team":"Providence","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Elijah Fisher","team":"Seton Hall","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Keyshawn Hall","team":"St. John's","order":"individual suit in New York","asOf":"2026-12-02","src":"si"},
  {"name":"Reed Bailey","team":"St. John's","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Babacar Sane","team":"St. John's","order":"individual suit in New York","asOf":"2026-12-02","src":"si"},
  {"name":"Filip Borovicanin","team":"Xavier","order":"Ohio case","asOf":"2026-12-02","src":"si"},
  {"name":"Sam Alexis","team":"Indiana","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Roddy Gayle Jr.","team":"Michigan","order":"individual suit in New York","asOf":"2026-12-02","src":"si"},
  {"name":"Kenny Noland","team":"Michigan","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Cade Tyson","team":"Minnesota","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Josh Reed","team":"Penn State","order":"Ohio case","asOf":"2026-12-02","src":"si"},
  {"name":"Tayshawn Comer","team":"Washington","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Braeden Carrington","team":"Wisconsin","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Caden Powell","team":"Baylor","order":"Ohio case","asOf":"2026-12-02","src":"si"},
  {"name":"Jaxon Kohler","team":"BYU","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"MJ Collins Jr.","team":"Cincinnati","order":"Ohio case","asOf":"2026-12-02","src":"si"},
  {"name":"Amani Lyles","team":"Cincinnati","order":"Ohio case","asOf":"2026-12-02","src":"si"},
  {"name":"Javontae Campbell","team":"Cincinnati","order":"Oklahoma case","asOf":"2026-12-02","src":"si"},
  {"name":"Iaroslav Niagu","team":"Colorado","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Chendall Weaver","team":"Houston","order":"individual suit in Texas","asOf":"2026-12-02","src":"si"},
  {"name":"Tamin Lipsey","team":"Iowa State","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Melvin Council Jr.","team":"Kansas","order":"individual suit in New York","asOf":"2026-12-02","src":"si"},
  {"name":"Tre White","team":"Kansas","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Trey Kaufman-Renn","team":"Kansas","order":"individual suit in Indiana","asOf":"2026-12-02","src":"si"},
  {"name":"Parsa Fallah","team":"Oklahoma State","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Kashie Natt","team":"Oklahoma State","order":"individual suit in Oklahoma","asOf":"2026-12-02","src":"si"},
  {"name":"Robbie Avila","team":"TCU","order":"individual suit in Missouri","asOf":"2026-12-02","src":"si"},
  {"name":"Donovan Atwell","team":"Texas Tech","order":"individual suit in Texas","asOf":"2026-12-02","src":"si"},
  {"name":"Darrion Williams","team":"Texas Tech","order":"Texas case","asOf":"2026-12-02","src":"si"},
  {"name":"Jamichael Stillwell","team":"Texas Tech","order":"individual suit in Texas","asOf":"2026-12-02","src":"si"},
  {"name":"Riley Kugel","team":"UCF","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Trey Campbell","team":"Utah","order":"individual suit in Utah","asOf":"2026-12-02","src":"si"},
  {"name":"Javan Buchanan","team":"West Virginia","order":"suit in West Virginia","asOf":"2026-12-02","src":"si"},
  {"name":"Brenen Lorient","team":"West Virginia","order":"suit in West Virginia","asOf":"2026-12-02","src":"si"},
  {"name":"Kolby King","team":"Auburn","order":"Ohio case","asOf":"2026-12-02","src":"si"},
  {"name":"Denzel Aberdeen","team":"Florida","order":"individual suit in Florida","asOf":"2026-12-02","src":"si"},
  {"name":"Donovan Dent","team":"LSU","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Skyy Clark","team":"LSU","order":"Kentucky case","asOf":"2026-12-02","src":"si"},
  {"name":"Kimani Hamilton","team":"Mississippi State","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Mark Mitchell","team":"Missouri","order":"Kentucky case","asOf":"2026-12-02","src":"si"},
  {"name":"B.J. Edwards","team":"Oklahoma","order":"restraining order in an individual suit in Oklahoma","asOf":"2026-12-02","src":"si"},
  {"name":"Duke Brennan","team":"Oklahoma","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Tae Davis","team":"Oklahoma","order":"individual suit in Oklahoma","asOf":"2026-12-02","src":"si"},
  {"name":"Micah Handlogten","team":"Ole Miss","order":"Texas case","asOf":"2026-12-02","src":"si"},
  {"name":"Corey Stephenson","team":"Ole Miss","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Jalen Washington","team":"Tennessee","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Jordan Pope","team":"Texas A&M","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Rylan Griffen","team":"Texas A&M","order":"individual suit in Texas","asOf":"2026-12-02","src":"si"},
  {"name":"Xaivian Lee","team":"Gonzaga","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Javon Bennett","team":"Gonzaga","order":"Ohio case","asOf":"2026-12-02","src":"si"},
  {"name":"Chauncey Wiggins","team":"Gonzaga","order":"restraining order in Washington state","asOf":"2026-12-02","src":"si"},
  {"name":"Jaden Henley","team":"Grand Canyon","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Tre Holloman","team":"Grand Canyon","order":"California case","asOf":"2026-12-02","src":"si"},
  {"name":"Dan Skillings Jr.","team":"Grand Canyon","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Dallin Hall","team":"Utah State","order":"Texas case","asOf":"2026-12-02","src":"si"},
  {"name":"Kenyon Giles","team":"Wichita State","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"Elijah Mahi","team":"Santa Clara","order":"Indiana case","asOf":"2026-12-02","src":"si"},
  {"name":"AJ Storr","team":"UNLV","order":"Indiana case","asOf":"2026-12-02","src":"si"},
];
const norm = s => String(s || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '').replace(/[^a-z]/g, '');
// Map of player id -> order, for the players in this season's ratings. Name and team must both
// match, so a namesake at another school is never tagged.
export function courtOrders(players) {
  const byName = new Map();
  for (const p of players) { const k = norm(p.name); byName.set(k, [...(byName.get(k) || []), p]); }
  const found = new Map();
  for (const o of COURT_ORDERS) {
    const hits = byName.get(norm(o.name)) || [];
    const onTeam = hits.filter(p => norm(p.team) === norm(o.team));
    const p = onTeam.length === 1 ? onTeam[0] : null;
    if (p) found.set(String(p.id), o);
  }
  return found;
}
