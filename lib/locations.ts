// SamSpy — places for Instagram's «Add location», by account (server only)
//
// Each account posts from its own city; a sending to it carries one place picked at random from
// the 20 best-known places there. The name is what goes into Instagram's location search; the
// address is there in case the name alone finds several places.
//
// Version history:
//   v0.1.0 (2026-12-03) — i0001 New York, i0002 Washington.

export interface Place {
  name: string;
  address: string;
}

export interface AccountCity {
  city: string;
  places: Place[];
}

const NEW_YORK: Place[] = [
  { name: 'Times Square', address: 'Manhattan, New York, NY 10036' },
  { name: 'Central Park', address: 'New York, NY 10024' },
  { name: 'Empire State Building', address: '20 W 34th St, New York, NY 10001' },
  { name: 'Statue of Liberty', address: 'Liberty Island, New York, NY 10004' },
  { name: 'Brooklyn Bridge', address: 'Brooklyn Bridge, New York, NY 10038' },
  { name: 'Rockefeller Center', address: '45 Rockefeller Plaza, New York, NY 10111' },
  { name: 'Top of the Rock', address: '30 Rockefeller Plaza, New York, NY 10112' },
  { name: 'The High Line', address: 'New York, NY 10011' },
  { name: 'Grand Central Terminal', address: '89 E 42nd St, New York, NY 10017' },
  { name: 'One World Observatory', address: '117 West St, New York, NY 10007' },
  { name: '9/11 Memorial & Museum', address: '180 Greenwich St, New York, NY 10007' },
  { name: 'The Metropolitan Museum of Art', address: '1000 5th Ave, New York, NY 10028' },
  { name: 'Fifth Avenue', address: '5th Ave, New York, NY' },
  { name: 'Chrysler Building', address: '405 Lexington Ave, New York, NY 10174' },
  { name: 'Wall Street', address: 'Wall St, New York, NY 10005' },
  { name: 'DUMBO', address: 'Brooklyn, NY 11201' },
  { name: 'Bryant Park', address: 'New York, NY 10018' },
  { name: 'Washington Square Park', address: 'New York, NY 10012' },
  { name: 'Vessel', address: '20 Hudson Yards, New York, NY 10001' },
  { name: 'Coney Island', address: 'Brooklyn, NY 11224' },
];

const WASHINGTON: Place[] = [
  { name: 'The White House', address: '1600 Pennsylvania Avenue NW, Washington, DC 20500' },
  { name: 'United States Capitol', address: 'First St SE, Washington, DC 20004' },
  { name: 'Lincoln Memorial', address: '2 Lincoln Memorial Cir NW, Washington, DC 20037' },
  { name: 'Washington Monument', address: '2 15th St NW, Washington, DC 20024' },
  { name: 'National Mall', address: 'Washington, DC 20560' },
  { name: 'National Air and Space Museum', address: '600 Independence Ave SW, Washington, DC 20560' },
  { name: 'National Museum of Natural History', address: '10th St & Constitution Ave NW, Washington, DC 20560' },
  { name: 'Thomas Jefferson Memorial', address: '16 E Basin Dr SW, Washington, DC 20242' },
  { name: 'Library of Congress', address: '101 Independence Ave SE, Washington, DC 20540' },
  { name: 'Georgetown', address: 'Washington, DC 20007' },
  { name: 'The Wharf', address: '760 Maine Ave SW, Washington, DC 20024' },
  { name: 'Union Station', address: '50 Massachusetts Ave NE, Washington, DC 20002' },
  { name: 'Lincoln Memorial Reflecting Pool', address: 'Washington, DC 20024' },
  { name: 'Tidal Basin', address: 'Washington, DC 20024' },
  { name: 'National Gallery of Art', address: 'Constitution Ave NW, Washington, DC 20565' },
  { name: 'Martin Luther King, Jr. Memorial', address: '1964 Independence Ave SW, Washington, DC 20024' },
  { name: 'Dupont Circle', address: 'Washington, DC 20036' },
  { name: "Ford's Theatre", address: '511 10th St NW, Washington, DC 20004' },
  { name: 'National Museum of African American History and Culture', address: '1400 Constitution Ave NW, Washington, DC 20560' },
  { name: 'Washington National Cathedral', address: '3101 Wisconsin Ave NW, Washington, DC 20016' },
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
