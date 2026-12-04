// SamSpy — places for Instagram's «Add location», by account (server only)
//
// Each account posts from its own city; a sending to it carries one place picked at random from
// the 20 best-known places there. `name` is typed into Instagram's location search; `address`
// is the short line Instagram shows under the name in its list (street, or area), so the right
// one can be picked when the search finds several places with the same name (Instagram's list
// is biased by where the phone is — «Washington Square Park» first finds Philadelphia).
//
// Version history:
//   v0.1.0 (2026-12-03) — i0001 New York, i0002 Washington.
//   v0.2.0 (2026-12-04) — names are unique landmarks (no «Fifth Avenue», «Wall Street», «DUMBO»,
//                         «Georgetown» — Instagram did not find them or found other places); the
//                         address is the short street line Instagram shows, not the full postal
//                         address. Washington: no political places (White House, Capitol,
//                         memorials to politicians, Library of Congress, Ford's Theatre) —
//                         museums, parks, the zoo, food markets, Georgetown and the Wharf instead.
//   v0.3.0 (2026-12-05) — i0002 moved from Washington to Chicago (20 famous places, same rules).

export interface Place {
  name: string;
  address: string;
}

export interface AccountCity {
  city: string;
  places: Place[];
}

const NEW_YORK: Place[] = [
  { name: 'Times Square', address: 'Manhattan, NY' },
  { name: 'Central Park', address: 'New York, NY' },
  { name: 'Empire State Building', address: '20 W 34th St' },
  { name: 'Statue of Liberty', address: 'Liberty Island' },
  { name: 'Brooklyn Bridge', address: 'Brooklyn Bridge' },
  { name: 'Rockefeller Center', address: '45 Rockefeller Plaza' },
  { name: 'Top of the Rock', address: '30 Rockefeller Plaza' },
  { name: 'The High Line', address: 'New York, NY' },
  { name: 'Grand Central Terminal', address: '89 E 42nd St' },
  { name: 'One World Observatory', address: '117 West St' },
  { name: '9/11 Memorial & Museum', address: '180 Greenwich St' },
  { name: 'The Metropolitan Museum of Art', address: '1000 5th Ave' },
  { name: 'Chrysler Building', address: '405 Lexington Ave' },
  { name: 'Flatiron Building', address: '175 5th Ave' },
  { name: 'Washington Square Park', address: '29 MacDougal St' },
  { name: 'Bryant Park', address: '6th Ave' },
  { name: 'Vessel', address: '20 Hudson Yards' },
  { name: 'Summit One Vanderbilt', address: '45 E 42nd St' },
  { name: 'Chelsea Market', address: '75 9th Ave' },
  { name: 'Coney Island Boardwalk', address: 'Brooklyn, NY' },
];

const CHICAGO: Place[] = [
  { name: 'Cloud Gate', address: '201 E Randolph St' },
  { name: 'Millennium Park', address: '201 E Randolph St' },
  { name: 'Navy Pier', address: '600 E Grand Ave' },
  { name: 'Skydeck Chicago', address: '233 S Wacker Dr' },
  { name: '360 CHICAGO', address: '875 N Michigan Ave' },
  { name: 'The Art Institute of Chicago', address: '111 S Michigan Ave' },
  { name: 'Buckingham Fountain', address: '301 S Columbus Dr' },
  { name: 'Chicago Riverwalk', address: 'Chicago, IL' },
  { name: 'Lincoln Park Zoo', address: '2001 N Clark St' },
  { name: 'Wrigley Field', address: '1060 W Addison St' },
  { name: 'Field Museum', address: '1400 S Lake Shore Dr' },
  { name: 'Shedd Aquarium', address: '1200 S Lake Shore Dr' },
  { name: 'Adler Planetarium', address: '1300 S Lake Shore Dr' },
  { name: 'Museum of Science and Industry', address: '5700 S Lake Shore Dr' },
  { name: 'The Magnificent Mile', address: 'N Michigan Ave' },
  { name: 'The Chicago Theatre', address: '175 N State St' },
  { name: 'Garfield Park Conservatory', address: '300 N Central Park Ave' },
  { name: 'North Avenue Beach', address: '1600 N Lake Shore Dr' },
  { name: 'Maggie Daley Park', address: '337 E Randolph St' },
  { name: 'Chicago Water Tower', address: '806 N Michigan Ave' },
];

export const ACCOUNT_CITIES: Record<string, AccountCity> = {
  i0001: { city: 'New York', places: NEW_YORK },
  i0002: { city: 'Chicago', places: CHICAGO },
};

export interface PickedPlace extends Place {
  account: string;
  city: string;
}

/** A random place of the account's city, or null for an account with no city. */
export function pickPlace(account: string | null | undefined): PickedPlace | null {
  const a = account ? ACCOUNT_CITIES[account] : undefined;
  if (!a) return null;
  const p = a.places[Math.floor(Math.random() * a.places.length)];
  return { ...p, account: account!, city: a.city };
}
