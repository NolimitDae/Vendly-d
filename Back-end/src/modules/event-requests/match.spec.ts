import { listingServes, townOf } from './match';

describe('event request matching', () => {
  const austin = { lat: 30.2672, lng: -97.7431 };
  const dallas = { lat: 32.7767, lng: -96.797 };

  it('takes the town from an address', () => {
    expect(townOf('Austin, TX 78701')).toBe('austin');
    expect(townOf(null)).toBe('');
  });

  it('matches by distance when both are on the map', () => {
    const listing = { ...austin, location: 'Austin, TX', service_radius_miles: 30 };
    expect(listingServes(listing, { ...austin, location: 'Austin' })).toBe(true);
    expect(listingServes(listing, { ...dallas, location: 'Dallas' })).toBe(false);
    expect(listingServes({ ...listing, service_radius_miles: 250 }, { ...dallas, location: 'Dallas' })).toBe(true);
  });

  it('never uses a reach under 25 miles', () => {
    const nearby = { lat: austin.lat + 0.25, lng: austin.lng, location: 'Round Rock' }; // ~17 miles
    expect(listingServes({ ...austin, location: 'Austin', service_radius_miles: 5 }, nearby)).toBe(true);
  });

  it('falls back to the town name without coordinates', () => {
    const listing = { lat: null, lng: null, location: 'Downtown Austin, TX', service_radius_miles: null };
    expect(listingServes(listing, { lat: null, lng: null, location: 'Austin, Texas' })).toBe(true);
    expect(listingServes(listing, { lat: null, lng: null, location: 'Houston' })).toBe(false);
    expect(listingServes(listing, { lat: null, lng: null, location: 'TX' })).toBe(false);
  });
});
