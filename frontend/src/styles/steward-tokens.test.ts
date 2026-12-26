import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcRoot = path.resolve(here, '..')
const require = createRequire(import.meta.url)

const SOURCE_EXTENSIONS = /\.(tsx?|jsx?|css)$/
const TEST_FILE = /\.(test|spec)\.[a-z]+$/
const TOKEN_USE = /--st-[a-zA-Z0-9-]+/g
const TOKEN_DECLARATION = /(--st-[a-zA-Z0-9-]+)\s*:/g

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    const isSource = SOURCE_EXTENSIONS.test(entry.name) && !TEST_FILE.test(entry.name)
    return isSource ? [full] : []
  })
}

function tokensUsedIn(files: string[]): Map<string, string[]> {
  const usedBy = new Map<string, string[]>()
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(TOKEN_USE)) {
      const where = usedBy.get(match[0]) ?? []
      usedBy.set(match[0], [...where, path.relative(srcRoot, file)])
    }
  }
  return usedBy
}

const DARK_BLOCKS = /\.dark[^{}]*\{[^}]*\}/g

/** What light mode gets: everything declared outside the dark blocks. */
function tokensDefinedIn(files: string[]): Set<string> {
  const defined = new Set<string>()
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').replace(DARK_BLOCKS, '').matchAll(TOKEN_DECLARATION)) {
      defined.add(match[1])
    }
  }
  return defined
}

describe('--st- design tokens', () => {
  it('every --st- variable the frontend uses is defined for light mode, not only for dark', () => {
    const definitionFiles = [
      require.resolve('@steward-apps/tokens/css'),
      require.resolve('@steward-apps/tokens/themes/chms'),
      path.join(srcRoot, 'styles', 'steward-tokens.css'),
      path.join(srcRoot, 'index.css'),
    ]
    const defined = tokensDefinedIn(definitionFiles)
    const usedBy = tokensUsedIn(sourceFiles(srcRoot))

    const undefinedTokens = [...usedBy.keys()]
      .filter((token) => !defined.has(token))
      .map((token) => `${token} (used in ${[...new Set(usedBy.get(token))].join(', ')})`)

    expect(undefinedTokens).toEqual([])
  })
})
