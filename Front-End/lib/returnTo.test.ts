import { safePath, signUpToBook, withReturn } from './returnTo';

describe('returnTo', () => {
  it('keeps pages on this site', () => {
    expect(safePath('/marketplace/abc?book=1')).toBe('/marketplace/abc?book=1');
    expect(safePath('/rentals/abc?from=2027-01-02&to=2027-01-03')).toBe('/rentals/abc?from=2027-01-02&to=2027-01-03');
  });
  it.each(['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', 'javascript:alert(1)', 'marketplace', '', null, '/login', '/login?redirect=/x', '/otp'])('refuses %p', (to) => {
    expect(safePath(to)).toBeNull();
  });
  it('adds the page to a link', () => {
    expect(withReturn('/login', null)).toBe('/login');
    expect(withReturn('/login', '/a?b=1')).toBe('/login?redirect=%2Fa%3Fb%3D1');
    expect(signUpToBook('/a')).toBe('/register?type=CLIENT&redirect=%2Fa');
  });
});
