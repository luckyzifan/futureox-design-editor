import { describe, expect, it } from 'vitest'
import { parsePluginManifest } from './manifest'
import { isPublicSuffixHost, matchNetworkAccess } from './network'

const allowed = ['https://api.example.test', '*.cdn.test', 'https://*.example.com', 'https://scoped.example.org/v1/', 'http://localhost:3000']

describe('plugin network access', () => {
  it('allows declared https origins, Figma https://*.domain wildcards, path prefixes, and explicit localhost', () => {
    expect(matchNetworkAccess('https://api.example.test/icons?q=1', allowed).ok).toBe(true)
    expect(matchNetworkAccess('https://images.cdn.test/a.png', allowed).ok).toBe(true)
    expect(matchNetworkAccess('https://sub.example.com/ok', allowed).ok).toBe(true)
    expect(matchNetworkAccess('https://scoped.example.org/v1/users', allowed).ok).toBe(true)
    expect(matchNetworkAccess('http://localhost:3000/dev', allowed).ok).toBe(true)
  })

  it('refuses other hosts, the wildcard apex, private IPv4/IPv6/mapped/metadata addresses, arbitrary ports, and public-suffix wildcards', () => {
    for (const url of [
      'https://evil.test/x',
      'https://cdn.test/apex',
      'https://example.com/apex',
      'https://scoped.example.org/v10/users',
      'http://api.example.test/insecure',
      'https://api.example.test:9222/json',
      'https://sub.example.com:8443/x',
      'http://localhost:8443/x',
      'http://10.1.1.1/',
      'http://169.254.169.254/latest',
      'https://[::ffff:169.254.169.254]/latest',
      'https://[::ffff:127.0.0.1]/admin',
      'https://[fd00::1]/internal',
      'https://[fe80::1]/linklocal',
      'https://[::1]:8443/loopback',
      'http://[::1]:3000/loopback',
      'https://user:pass@api.example.test/',
      'file:///etc/passwd',
      'https://metadata.google.internal/',
    ]) expect(matchNetworkAccess(url, allowed).ok, url).toBe(false)
    expect(matchNetworkAccess('https://api.example.test/', ['none']).ok).toBe(false)
    // Even if a manifest tries to allow IPv6 private literals or broad public-suffix wildcards, fail closed!
    expect(matchNetworkAccess('https://[::ffff:169.254.169.254]/latest', ['https://[::ffff:169.254.169.254]']).ok).toBe(false)
    expect(matchNetworkAccess('https://[fd00::1]/', ['https://[fd00::1]']).ok).toBe(false)
    expect(matchNetworkAccess('https://[fe80::1]/', ['https://[fe80::1]']).ok).toBe(false)
    expect(matchNetworkAccess('https://[::1]:8443/', ['https://[::1]:8443']).ok).toBe(false)
    expect(matchNetworkAccess('https://bank.co.uk/api', ['https://*.co.uk']).ok).toBe(false)
    expect(matchNetworkAccess('https://victim.github.io/x', ['https://*.github.io']).ok).toBe(false)
    expect(isPublicSuffixHost('co.uk')).toBe(true)
    expect(isPublicSuffixHost('com.cn')).toBe(true)
    expect(isPublicSuffixHost('example.com')).toBe(false)
  })

  it('#2677 production manifest parsing excludes devAllowedDomains unless explicitly opted in', () => {
    const raw = {
      name: 'Prod', id: 'prod.net', api: '1.0.0', main: 'code.js',
      networkAccess: { allowedDomains: ['https://api.example.test'], devAllowedDomains: ['http://localhost:3000'] },
    }
    const prod = parsePluginManifest(raw)
    expect(prod.networkDomains).toEqual(['https://api.example.test'])
    expect(prod.devNetworkDomains).toEqual(['http://localhost:3000'])
    expect(matchNetworkAccess('http://localhost:3000/dev', prod.networkDomains).ok).toBe(false)
    const dev = parsePluginManifest(raw, { allowDevDomains: true })
    expect(dev.networkDomains).toEqual(['https://api.example.test', 'http://localhost:3000'])
  })
})
