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

const WASHINGTON: Place[] = [
  { name: 'National Air and Space Museum', address: '600 Independence Ave SW' },
  { name: 'Smithsonian National Museum of Natural History', address: '10th St & Constitution Ave NW' },
  { name: 'National Gallery of Art', address: 'Constitution Ave NW' },
  { name: 'Smithsonian National Zoo', address: '3001 Connecticut Ave NW' },
  { name: 'Washington National Cathedral', address: '3101 Wisconsin Ave NW' },
  { name: 'The Wharf DC', address: '760 Maine Ave SW' },
  { name: 'Georgetown Waterfront Park', address: '3303 Water St NW' },
  { name: 'Tidal Basin', address: 'Washington, DC' },
  { name: 'Dupont Circle', address: 'Washington, DC' },
  { name: 'Union Market', address: '1309 5th St NE' },
  { name: 'Eastern Market', address: '225 7th St SE' },
  { name: 'United States Botanic Garden', address: '100 Maryland Ave SW' },
  { name: 'Georgetown University', address: '3700 O St NW' },
  { name: 'Hirshhorn Museum and Sculpture Garden', address: '700 Independence Ave SW' },
  { name: 'Renwick Gallery', address: '1661 Pennsylvania Ave NW' },
  { name: 'Rock Creek Park', address: 'Washington, DC' },
  { name: "Ben's Chili Bowl", address: '1213 U St NW' },
  { name: 'Exorcist Steps', address: '3600 Prospect St NW' },
  { name: 'Meridian Hill Park', address: '16th St NW' },
  { name: 'Smithsonian Castle', address: '1000 Jefferson Dr SW' },
];

export const ACCOUNT_CITIES: Record<string, AccountCity> = {
  i0001: { city: 'New York', places: NEW_YORK },
  i0002: { city: 'Washington', places: WASHINGTON },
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
