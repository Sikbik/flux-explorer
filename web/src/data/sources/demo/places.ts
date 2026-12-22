/**
 * Where the simulated nodes live. As on the real network, a few data centre cities hold most of them and
 * the rest is spread over hundreds of small sites. The cities and their shares follow the real network;
 * the small sites are random points inside a region, and all operators are invented. They use the AS
 * numbers reserved for documentation (RFC 5398).
 *
 * Addresses come from the documentation ranges (RFC 5737) and, as those hold only 762 hosts, from the
 * range for benchmarks (RFC 2544). None of them exists on the internet.
 */
import type { NodeLocation } from "../../geo";
import { hash, odds, Random } from "./random";

type Area = "north" | "central" | "west" | "south" | "america" | "asia";

/** nodes (roughly), region, country, code, latitude, longitude, area, in a data centre */
type City = readonly [number, string, string, string, number, number, Area, boolean];

const CITIES: readonly City[] = [
  [1190, "Uusimaa", "Finland", "FI", 60.17, 24.94, "north", true],
  [530, "Saxony", "Germany", "DE", 50.48, 12.37, "central", true],
  [510, "Hesse", "Germany", "DE", 50.16, 8.48, "central", true],
  [350, "Bavaria", "Germany", "DE", 49.45, 11.08, "central", true],
  [260, "Capital Region", "Denmark", "DK", 55.68, 12.53, "north", false],
  [230, "North Carolina", "United States", "US", 35.78, -78.64, "america", false],
  [180, "Île-de-France", "France", "FR", 48.86, 2.35, "west", true],
  [140, "Mazovia", "Poland", "PL", 52.23, 21.01, "central", false],
  [125, "British Columbia", "Canada", "CA", 49.25, -123.12, "america", true],
  [115, "Missouri", "United States", "US", 37.21, -93.29, "america", true],
  [105, "Rostov Oblast", "Russia", "RU", 47.24, 39.71, "central", false],
  [80, "Madrid", "Spain", "ES", 40.42, -3.7, "south", true],
  [65, "Zealand", "Denmark", "DK", 55.44, 11.79, "north", false],
  [60, "Riga", "Latvia", "LV", 56.95, 24.11, "north", false],
  [55, "Hauts-de-France", "France", "FR", 50.69, 3.17, "west", true],
  [50, "Manama", "Bahrain", "BH", 26.22, 50.58, "asia", false],
  [50, "Moscow", "Russia", "RU", 55.76, 37.62, "central", false],
  [45, "Quebec", "Canada", "CA", 45.5, -73.57, "america", true],
  [45, "Berlin", "Germany", "DE", 52.52, 13.4, "central", true],
  [42, "Kentucky", "United States", "US", 38.04, -84.5, "america", false],
  [40, "Texas", "United States", "US", 32.78, -96.8, "america", true],
  [40, "Gelderland", "Netherlands", "NL", 51.99, 5.9, "west", false],
  [40, "Kyiv", "Ukraine", "UA", 50.45, 30.52, "central", false],
  [40, "Illinois", "United States", "US", 41.88, -87.63, "america", true],
  [36, "Minnesota", "United States", "US", 44.98, -93.27, "america", false],
  [34, "Florida", "United States", "US", 27.95, -82.46, "america", false],
  [32, "Ontario", "Canada", "CA", 43.65, -79.38, "america", false],
  [30, "Virginia", "United States", "US", 39.04, -77.49, "america", true],
  [28, "England", "United Kingdom", "GB", 52.95, -1.15, "west", false],
  [26, "Dubai", "United Arab Emirates", "AE", 25.2, 55.27, "asia", false],
  [22, "England", "United Kingdom", "GB", 51.51, -0.13, "west", true],
  [20, "Pays de la Loire", "France", "FR", 47.22, -1.55, "west", false],
  [18, "Rogaland", "Norway", "NO", 58.97, 5.73, "north", false],
  [17, "St. Petersburg", "Russia", "RU", 59.94, 30.31, "north", true],
  [16, "Grand Est", "France", "FR", 48.57, 7.75, "west", true],
  [16, "Agder", "Norway", "NO", 58.15, 8.0, "north", false],
  [14, "California", "United States", "US", 34.05, -118.24, "america", true],
  [13, "Auvergne-Rhône-Alpes", "France", "FR", 45.76, 4.84, "west", false],
  [12, "South Holland", "Netherlands", "NL", 51.92, 4.48, "west", true],
  [12, "Bucharest", "Romania", "RO", 44.43, 26.1, "south", false],
  [10, "Singapore", "Singapore", "SG", 1.35, 103.82, "asia", true],
  [10, "Bratislava", "Slovakia", "SK", 48.15, 17.11, "central", false],
  [9, "Oregon", "United States", "US", 45.52, -122.68, "america", true],
  [9, "Zurich", "Switzerland", "CH", 47.38, 8.54, "central", true],
  [8, "New South Wales", "Australia", "AU", -33.87, 151.21, "asia", false],
  [8, "Lisbon", "Portugal", "PT", 38.72, -9.14, "south", false],
  [8, "Tokyo", "Japan", "JP", 35.68, 139.69, "asia", true],
  [7, "Stockholm", "Sweden", "SE", 59.33, 18.07, "north", false],
];

/** region, country, code, area, number of sites, and the land they are on: south, north, west, east */
type Countryside = readonly [string, string, string, Area, number, number, number, number, number];

const COUNTRYSIDE: readonly Countryside[] = [
  ["Lower Saxony", "Germany", "DE", "central", 9, 52.1, 53.2, 8.2, 10.6],
  ["North Rhine-Westphalia", "Germany", "DE", "central", 12, 50.9, 51.9, 6.6, 8.6],
  ["Bavaria", "Germany", "DE", "central", 10, 48.2, 49.9, 10.6, 12.3],
  ["Baden-Württemberg", "Germany", "DE", "central", 9, 48.0, 49.2, 8.4, 9.9],
  ["Rhineland-Palatinate", "Germany", "DE", "central", 5, 49.4, 50.4, 7.0, 8.0],
  ["Brandenburg", "Germany", "DE", "central", 5, 51.9, 53.0, 12.6, 14.0],
  ["Schleswig-Holstein", "Germany", "DE", "central", 3, 53.9, 54.3, 9.5, 10.0],
  ["Thuringia", "Germany", "DE", "central", 4, 50.7, 51.2, 10.4, 11.8],
  ["Hesse", "Germany", "DE", "central", 5, 50.3, 51.3, 8.8, 9.7],
  ["Auvergne-Rhône-Alpes", "France", "FR", "west", 6, 45.2, 46.2, 3.2, 5.6],
  ["Occitanie", "France", "FR", "west", 6, 43.4, 44.4, 0.5, 2.7],
  ["Nouvelle-Aquitaine", "France", "FR", "west", 5, 44.6, 46.4, -0.4, 1.6],
  ["Brittany", "France", "FR", "west", 4, 47.9, 48.4, -3.2, -1.8],
  ["Normandy", "France", "FR", "west", 3, 48.7, 49.2, -0.4, 1.2],
  ["Grand Est", "France", "FR", "west", 4, 48.2, 49.2, 4.0, 6.6],
  ["Centre-Val de Loire", "France", "FR", "west", 3, 46.9, 48.0, 0.9, 2.6],
  ["Bourgogne-Franche-Comté", "France", "FR", "west", 3, 46.8, 47.7, 3.6, 5.2],
  ["Provence-Alpes-Côte d'Azur", "France", "FR", "west", 4, 43.6, 44.3, 5.2, 6.4],
  ["England", "United Kingdom", "GB", "west", 16, 51.6, 53.4, -2.4, -0.4],
  ["Scotland", "United Kingdom", "GB", "west", 3, 55.6, 55.9, -4.2, -3.2],
  ["Wales", "United Kingdom", "GB", "west", 2, 52.0, 52.9, -3.7, -3.1],
  ["Leinster", "Ireland", "IE", "west", 3, 52.7, 53.6, -7.6, -6.6],
  ["North Brabant", "Netherlands", "NL", "west", 6, 51.4, 51.7, 4.6, 5.9],
  ["Overijssel", "Netherlands", "NL", "west", 3, 52.2, 52.6, 6.1, 6.8],
  ["Utrecht", "Netherlands", "NL", "west", 3, 52.0, 52.2, 4.9, 5.5],
  ["Flanders", "Belgium", "BE", "west", 6, 50.8, 51.2, 3.2, 5.4],
  ["Wallonia", "Belgium", "BE", "west", 2, 50.0, 50.5, 4.4, 5.8],
  ["Luxembourg", "Luxembourg", "LU", "west", 1, 49.6, 49.9, 6.0, 6.3],
  ["Aargau", "Switzerland", "CH", "central", 4, 47.2, 47.5, 7.9, 8.4],
  ["Bern", "Switzerland", "CH", "central", 3, 46.8, 47.1, 7.2, 7.8],
  ["Upper Austria", "Austria", "AT", "central", 4, 47.9, 48.5, 13.4, 14.7],
  ["Lower Austria", "Austria", "AT", "central", 4, 48.0, 48.7, 15.3, 16.5],
  ["Styria", "Austria", "AT", "central", 2, 47.0, 47.6, 14.6, 15.7],
  ["Lombardy", "Italy", "IT", "south", 6, 45.1, 45.8, 8.9, 10.4],
  ["Veneto", "Italy", "IT", "south", 4, 45.3, 45.9, 11.2, 12.1],
  ["Piedmont", "Italy", "IT", "south", 3, 44.6, 45.5, 7.5, 8.5],
  ["Tuscany", "Italy", "IT", "south", 2, 43.1, 43.9, 10.9, 11.8],
  ["Lazio", "Italy", "IT", "south", 2, 41.7, 42.3, 12.6, 13.2],
  ["Castile and León", "Spain", "ES", "south", 3, 41.2, 42.4, -5.6, -3.6],
  ["Aragon", "Spain", "ES", "south", 2, 41.0, 42.0, -1.6, -0.2],
  ["Andalusia", "Spain", "ES", "south", 4, 37.2, 38.1, -5.8, -3.5],
  ["Catalonia", "Spain", "ES", "south", 4, 41.6, 42.1, 1.0, 2.3],
  ["Norte", "Portugal", "PT", "south", 3, 41.1, 41.7, -8.3, -7.2],
  ["Centro", "Portugal", "PT", "south", 2, 39.9, 40.6, -8.3, -7.4],
  ["Greater Poland", "Poland", "PL", "central", 5, 51.9, 52.7, 16.3, 18.0],
  ["Lesser Poland", "Poland", "PL", "central", 4, 49.8, 50.3, 19.6, 20.9],
  ["Łódź", "Poland", "PL", "central", 3, 51.4, 52.0, 18.9, 20.1],
  ["Lower Silesia", "Poland", "PL", "central", 4, 50.9, 51.4, 16.2, 17.3],
  ["Pomerania", "Poland", "PL", "central", 3, 53.8, 54.3, 17.5, 18.3],
  ["Lublin", "Poland", "PL", "central", 2, 50.8, 51.6, 22.2, 23.2],
  ["Central Bohemia", "Czechia", "CZ", "central", 5, 49.8, 50.3, 14.0, 15.1],
  ["South Moravia", "Czechia", "CZ", "central", 3, 48.9, 49.4, 16.3, 17.0],
  ["Žilina", "Slovakia", "SK", "central", 3, 48.7, 49.2, 18.5, 19.3],
  ["Pest", "Hungary", "HU", "central", 4, 47.2, 47.7, 18.9, 19.8],
  ["Cluj", "Romania", "RO", "south", 3, 46.5, 47.0, 23.4, 24.2],
  ["Timiș", "Romania", "RO", "south", 2, 45.5, 45.9, 20.9, 21.8],
  ["Plovdiv", "Bulgaria", "BG", "south", 3, 42.0, 42.4, 24.5, 25.1],
  ["Thessaly", "Greece", "GR", "south", 2, 39.4, 39.8, 21.9, 22.4],
  ["Zagreb County", "Croatia", "HR", "south", 2, 45.6, 45.9, 15.7, 16.5],
  ["Central Slovenia", "Slovenia", "SI", "south", 2, 45.9, 46.2, 14.3, 14.9],
  ["Vojvodina", "Serbia", "RS", "south", 2, 45.1, 45.9, 19.7, 20.5],
  ["Lviv Oblast", "Ukraine", "UA", "central", 3, 49.5, 50.1, 23.6, 24.7],
  ["Kyiv Oblast", "Ukraine", "UA", "central", 3, 49.9, 50.3, 29.8, 31.2],
  ["Kaunas County", "Lithuania", "LT", "north", 3, 54.7, 55.2, 23.5, 24.4],
  ["Vidzeme", "Latvia", "LV", "north", 2, 57.0, 57.5, 24.9, 25.9],
  ["Tartu County", "Estonia", "EE", "north", 2, 58.2, 58.6, 26.3, 27.0],
  ["Pirkanmaa", "Finland", "FI", "north", 4, 61.3, 61.9, 23.2, 24.4],
  ["Central Finland", "Finland", "FI", "north", 3, 62.0, 62.9, 25.0, 26.2],
  ["North Ostrobothnia", "Finland", "FI", "north", 3, 64.2, 65.0, 25.8, 27.0],
  ["Southwest Finland", "Finland", "FI", "north", 2, 60.5, 60.9, 22.4, 23.2],
  ["Västra Götaland", "Sweden", "SE", "north", 4, 57.7, 58.3, 12.4, 13.9],
  ["Skåne", "Sweden", "SE", "north", 3, 55.7, 56.2, 13.3, 14.0],
  ["Östergötland", "Sweden", "SE", "north", 2, 58.1, 58.5, 15.2, 16.0],
  ["Norrbotten", "Sweden", "SE", "north", 1, 65.7, 66.4, 20.8, 21.8],
  ["Innlandet", "Norway", "NO", "north", 3, 60.5, 61.4, 10.4, 11.6],
  ["Akershus", "Norway", "NO", "north", 4, 59.6, 60.2, 10.9, 11.4],
  ["Trøndelag", "Norway", "NO", "north", 2, 62.8, 63.2, 9.8, 11.2],
  ["Central Jutland", "Denmark", "DK", "north", 6, 55.9, 56.5, 8.7, 9.8],
  ["Southern Denmark", "Denmark", "DK", "north", 3, 55.2, 55.6, 8.9, 9.3],
  ["Moscow Oblast", "Russia", "RU", "central", 5, 55.3, 56.2, 36.4, 38.9],
  ["Tatarstan", "Russia", "RU", "central", 2, 55.2, 55.7, 49.6, 51.5],
  ["Sverdlovsk Oblast", "Russia", "RU", "central", 3, 56.5, 57.2, 59.9, 61.2],
  ["Novosibirsk Oblast", "Russia", "RU", "asia", 2, 54.8, 55.3, 82.2, 83.6],
  ["Krasnodar Krai", "Russia", "RU", "central", 3, 45.0, 45.6, 38.7, 40.2],
  ["Ankara", "Türkiye", "TR", "south", 2, 39.6, 40.1, 32.3, 33.2],
  ["Texas", "United States", "US", "america", 11, 30.2, 33.2, -98.9, -95.6],
  ["California", "United States", "US", "america", 9, 36.4, 38.6, -121.2, -119.6],
  ["Oregon", "United States", "US", "america", 4, 44.2, 45.4, -123.2, -121.6],
  ["Washington", "United States", "US", "america", 6, 46.9, 47.9, -121.9, -119.8],
  ["Colorado", "United States", "US", "america", 6, 38.6, 40.4, -105.1, -103.6],
  ["Arizona", "United States", "US", "america", 5, 32.6, 33.9, -112.6, -111.2],
  ["Utah", "United States", "US", "america", 3, 39.9, 41.0, -111.9, -111.4],
  ["Ohio", "United States", "US", "america", 7, 39.6, 41.1, -84.2, -81.6],
  ["Pennsylvania", "United States", "US", "america", 6, 40.1, 41.2, -79.8, -75.8],
  ["New York", "United States", "US", "america", 5, 42.2, 43.0, -77.8, -74.2],
  ["Michigan", "United States", "US", "america", 5, 42.2, 43.4, -85.4, -83.4],
  ["Georgia", "United States", "US", "america", 5, 32.9, 34.2, -84.6, -82.8],
  ["Florida", "United States", "US", "america", 4, 28.1, 29.6, -82.2, -81.5],
  ["North Carolina", "United States", "US", "america", 6, 35.2, 36.2, -81.8, -79.2],
  ["Tennessee", "United States", "US", "america", 5, 35.4, 36.3, -87.9, -84.3],
  ["Kentucky", "United States", "US", "america", 4, 37.0, 38.0, -86.9, -83.6],
  ["Indiana", "United States", "US", "america", 4, 39.2, 41.1, -86.9, -85.2],
  ["Wisconsin", "United States", "US", "america", 3, 43.0, 44.6, -90.2, -88.6],
  ["Kansas", "United States", "US", "america", 2, 37.6, 39.1, -98.0, -95.2],
  ["Massachusetts", "United States", "US", "america", 4, 42.1, 42.6, -72.6, -71.3],
  ["Virginia", "United States", "US", "america", 4, 37.2, 38.3, -79.3, -77.6],
  ["Idaho", "United States", "US", "america", 2, 43.4, 43.8, -116.6, -114.5],
  ["Oklahoma", "United States", "US", "america", 2, 35.1, 36.3, -98.0, -95.7],
  ["Ontario", "Canada", "CA", "america", 6, 43.3, 44.3, -81.2, -80.0],
  ["Quebec", "Canada", "CA", "america", 6, 45.4, 46.6, -73.2, -71.2],
  ["Alberta", "Canada", "CA", "america", 4, 51.0, 53.6, -114.4, -112.9],
  ["British Columbia", "Canada", "CA", "america", 2, 49.2, 50.2, -120.4, -119.2],
  ["Manitoba", "Canada", "CA", "america", 1, 49.5, 50.1, -98.4, -96.6],
  ["Querétaro", "Mexico", "MX", "america", 1, 20.4, 20.9, -100.6, -99.8],
  ["São Paulo", "Brazil", "BR", "america", 5, -23.3, -21.6, -49.2, -46.6],
  ["Minas Gerais", "Brazil", "BR", "america", 2, -20.4, -19.2, -45.2, -43.4],
  ["Paraná", "Brazil", "BR", "america", 2, -25.6, -23.6, -51.9, -49.2],
  ["Buenos Aires Province", "Argentina", "AR", "america", 3, -35.4, -34.5, -60.3, -58.7],
  ["Córdoba", "Argentina", "AR", "america", 1, -32.2, -31.1, -64.3, -62.8],
  ["Cundinamarca", "Colombia", "CO", "america", 1, 4.5, 5.2, -74.4, -73.8],
  ["New South Wales", "Australia", "AU", "asia", 4, -34.3, -32.9, 148.9, 150.6],
  ["Victoria", "Australia", "AU", "asia", 4, -37.6, -36.4, 143.6, 145.6],
  ["Queensland", "Australia", "AU", "asia", 3, -27.9, -27.1, 151.8, 152.9],
  ["Western Australia", "Australia", "AU", "asia", 2, -32.3, -31.7, 116.0, 116.6],
  ["Waikato", "New Zealand", "NZ", "asia", 2, -38.1, -37.5, 175.2, 175.7],
  ["Saitama", "Japan", "JP", "asia", 3, 35.9, 36.1, 138.9, 139.8],
  ["Aichi", "Japan", "JP", "asia", 2, 34.9, 35.3, 137.0, 137.5],
  ["Gyeonggi", "South Korea", "KR", "asia", 3, 37.1, 37.8, 127.1, 127.6],
  ["Đồng Nai", "Vietnam", "VN", "asia", 3, 10.9, 11.3, 106.9, 107.4],
  ["Bangkok", "Thailand", "TH", "asia", 2, 13.7, 14.2, 100.4, 100.9],
  ["Selangor", "Malaysia", "MY", "asia", 2, 2.9, 3.4, 101.5, 101.8],
  ["West Java", "Indonesia", "ID", "asia", 2, -7.1, -6.6, 106.8, 107.8],
  ["Karnataka", "India", "IN", "asia", 3, 12.7, 13.4, 77.0, 77.9],
  ["Maharashtra", "India", "IN", "asia", 2, 18.4, 19.2, 73.6, 74.6],
  ["Gauteng", "South Africa", "ZA", "asia", 3, -26.4, -25.7, 27.7, 28.5],
];

/** Nodes at a small site, one to eight like the ports of a single address. */
const SMALL_SITES = [1, 1, 1, 2, 3, 4, 6, 8, 8];

/** Data centres and the lines to homes and offices, by area */
const NETWORKS: Record<Area, { hosting: readonly [string, string][]; access: readonly [string, string][] }> = {
  north: {
    hosting: [["Simulated Cloud North", "AS64496"]],
    access: [
      ["Simulated Nordic Broadband", "AS64497"],
      ["Simulated Fjord Telecom", "AS64498"],
    ],
  },
  central: {
    hosting: [
      ["Simulated Rack and Metal", "AS64499"],
      ["Simulated Cloud Central", "AS64500"],
    ],
    access: [
      ["Simulated Rhine Telecom", "AS64501"],
      ["Simulated Vistula Net", "AS64502"],
    ],
  },
  west: {
    hosting: [["Simulated Channel Hosting", "AS64503"]],
    access: [["Simulated Western Fibre", "AS64504"]],
  },
  south: {
    hosting: [["Simulated Mediterranean Cloud", "AS64505"]],
    access: [["Simulated Southern Telecom", "AS64506"]],
  },
  america: {
    hosting: [
      ["Simulated Twin Coast Cloud", "AS64507"],
      ["Simulated Prairie Data", "AS64508"],
    ],
    access: [
      ["Simulated Continental Cable", "AS64509"],
      ["Simulated Great Lakes Fibre", "AS64510"],
    ],
  },
  asia: {
    hosting: [["Simulated Pacific Cloud", "AS64511"]],
    access: [["Simulated Harbour Telecom", "AS65536"]],
  },
};

const round = (degrees: number) => Math.round(degrees * 1e4) / 1e4;

/** Every place with the number of nodes it attracts. The map is the same for every seed. */
function survey(): { places: NodeLocation[]; weights: number[] } {
  const random = new Random(0x517e5);
  const places: NodeLocation[] = [];
  const weights: number[] = [];
  const add = (weight: number, place: Omit<NodeLocation, "org" | "asn">, area: Area) => {
    const networks = NETWORKS[area][place.hosting ? "hosting" : "access"];
    const [org, asn] = networks[random.below(networks.length)]!;
    places.push({ ...place, org, asn });
    weights.push(weight);
  };
  for (const [weight, region, country, countryCode, lat, lon, area, hosting] of CITIES) {
    add(weight, { lat, lon, country, countryCode, region, hosting }, area);
  }
  for (const [region, country, countryCode, area, sites, south, north, west, east] of COUNTRYSIDE) {
    for (let i = 0; i < sites; i++) {
      const lat = round(south + random.unit() * (north - south));
      const lon = round(west + random.unit() * (east - west));
      const weight = SMALL_SITES[random.below(SMALL_SITES.length)]!;
      add(weight, { lat, lon, country, countryCode, region, hosting: random.unit() < 0.12 }, area);
    }
  }
  return { places, weights };
}

const { places: PLACES, weights } = survey();
const PLACE_ODDS = odds(weights);

const DOCUMENTATION = ["192.0.2", "198.51.100", "203.0.113"] as const;
const HOSTS_PER_RANGE = 254;

/** The IP of a host; every index has its own. */
export function hostIp(host: number): string {
  const range = DOCUMENTATION[Math.floor(host / HOSTS_PER_RANGE)];
  const last = (host % HOSTS_PER_RANGE) + 1;
  if (range) return `${range}.${last}`;
  const block = Math.floor(host / HOSTS_PER_RANGE) - DOCUMENTATION.length;
  return `198.${18 + (block >> 8)}.${block & 255}.${last}`;
}

/** Hosts at the same place share its position. */
export function hostLocation(seed: number, host: number): NodeLocation {
  return PLACES[new Random(hash(seed, host, 0x91ace)).pick(PLACE_ODDS)]!;
}
