import { describe, expect, it } from 'vitest';
import { compareVersions } from './core-binary.service';

describe('compareVersions', () => {
  it('orders release versions numerically, not as text', () => {
    expect(compareVersions('1.14.4', '1.14.10')).toBeLessThan(0);
    expect(compareVersions('1.14.11', '1.14.4')).toBeGreaterThan(0);
    expect(compareVersions('1.15.0', '1.14.99')).toBeGreaterThan(0);
    expect(compareVersions('1.14.4', 'v1.14.4')).toBe(0);
  });

  it('ranks a prerelease below its release', () => {
    expect(compareVersions('1.14.0-alpha', '1.14.0')).toBeLessThan(0);
    expect(compareVersions('1.14.0', '1.14.0-alpha')).toBeGreaterThan(0);
  });

  it('compares purely numeric prerelease identifiers numerically, not as text', () => {
    // The old string comparison ranked "rc.10" below "rc.9".
    expect(compareVersions('1.14.0-rc.9', '1.14.0-rc.10')).toBeLessThan(0);
    expect(compareVersions('1.14.0-rc.10', '1.14.0-rc.9')).toBeGreaterThan(0);
  });

  it('ranks numeric prerelease identifiers below alphanumeric ones', () => {
    expect(compareVersions('1.14.0-rc.1', '1.14.0-rc.beta')).toBeLessThan(0);
  });

  it('compares alphanumeric prerelease identifiers as text (semver §11)', () => {
    // "alpha9" and "alpha10" are one alphanumeric identifier each; ASCII order puts "9" above "1".
    expect(compareVersions('1.14.0-alpha9', '1.14.0-alpha10')).toBeGreaterThan(0);
  });

  it('ranks a shorter prerelease run lower when the shared parts are equal', () => {
    expect(compareVersions('1.14.0-alpha.1', '1.14.0-alpha.1.1')).toBeLessThan(0);
    expect(compareVersions('1.14.0-alpha.1.1', '1.14.0-alpha.1')).toBeGreaterThan(0);
  });

  it('keeps the api-service gate (>= 1.14.0-alpha) working', () => {
    expect(compareVersions('1.14.0-alpha', '1.14.0-alpha')).toBe(0);
    expect(compareVersions('1.14.0-alpha.1', '1.14.0-alpha')).toBeGreaterThan(0);
    expect(compareVersions('1.13.9', '1.14.0-alpha')).toBeLessThan(0);
  });
});