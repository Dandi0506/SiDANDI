// Phase 3 Gate 7B — Static Regression Tests for Multi-Stage Docker Build Integration
// Verifies all structural, immutability, security, and runtime-preservation invariants
// of D:\SiDANDI\Dockerfile for building and embedding SiDANDI Field under /app/dist/field.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DOCKERFILE_PATH = path.resolve(__dirname, '..', 'Dockerfile')
const EXPECTED_FIELD_REPO_URL = 'https://github.com/Dandi0506/SiDANDI-Field.git'
const EXPECTED_FIELD_COMMIT_SHA = '37fc2594d00c5220ec68f37ccb81bc8ee3159c5b'

/**
 * Splits a Dockerfile into named stages keyed by the `AS <stage>` alias.
 */
function parseStages(dockerfileText) {
  const lines = dockerfileText.split(/\r?\n/)
  const stages = []
  let current = null

  for (const line of lines) {
    const fromMatch = line.match(/^\s*FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i)
    if (fromMatch) {
      current = {
        baseImage: fromMatch[1],
        name: fromMatch[2] || `stage-${stages.length}`,
        lines: [line],
      }
      stages.push(current)
    } else if (current) {
      current.lines.push(line)
    }
  }

  return stages.map((stage) => ({
    ...stage,
    text: stage.lines.join('\n'),
  }))
}

describe('Phase 3 Gate 7B — Multi-Stage Dockerfile & Immutable Field SHA Pinning', () => {
  const dockerfile = fs.readFileSync(DOCKERFILE_PATH, 'utf8')
  const stages = parseStages(dockerfile)
  const fieldBuilder = stages.find((s) => s.name === 'field-builder')
  const runtimeStage = stages.find((s) => s.name === 'runtime')

  it('1. defines a two-stage multi-stage build (field-builder -> runtime) on Node 22', () => {
    assert.equal(stages.length, 2, 'Expected exactly 2 Docker stages')
    assert.ok(fieldBuilder, 'Expected stage named field-builder')
    assert.ok(runtimeStage, 'Expected stage named runtime')
    assert.equal(fieldBuilder.baseImage, 'node:22-bookworm-slim')
    assert.equal(runtimeStage.baseImage, 'node:22-bookworm-slim')
  })

  it('2. pins the public SiDANDI-Field repository URL via ARG FIELD_REPO_URL', () => {
    const repoMatch = fieldBuilder.text.match(/^\s*ARG\s+FIELD_REPO_URL=(\S+)\s*$/m)
    assert.ok(repoMatch, 'Missing ARG FIELD_REPO_URL in field-builder')
    assert.equal(repoMatch[1], EXPECTED_FIELD_REPO_URL)
  })

  it('3. pins the exact immutable Phase 3 Field commit SHA via ARG FIELD_COMMIT_SHA', () => {
    const shaMatch = fieldBuilder.text.match(/^\s*ARG\s+FIELD_COMMIT_SHA=(\S+)\s*$/m)
    assert.ok(shaMatch, 'Missing ARG FIELD_COMMIT_SHA in field-builder')
    assert.equal(shaMatch[1], EXPECTED_FIELD_COMMIT_SHA)
    assert.match(shaMatch[1], /^[0-9a-f]{40}$/)
  })

  it('4. validates FIELD_COMMIT_SHA as a strict 40-char lowercase hex SHA before fetching', () => {
    const expected40HexGlob = '[0-9a-f]'.repeat(40)
    assert.ok(
      fieldBuilder.text.includes(expected40HexGlob),
      'Expected strict 40-char lowercase hex validation in field-builder',
    )
    assert.match(fieldBuilder.text, /set -eu/)
  })

  it('5. performs shallow fetch of exact commit SHA and detached checkout', () => {
    assert.match(fieldBuilder.text, /git init \./)
    assert.match(fieldBuilder.text, /git remote add origin "\$FIELD_REPO_URL"/)
    assert.match(fieldBuilder.text, /git fetch --depth 1 origin "\$FIELD_COMMIT_SHA"/)
    assert.match(fieldBuilder.text, /git checkout --detach FETCH_HEAD/)
  })

  it('6. verifies checked-out HEAD against FIELD_COMMIT_SHA (fail-fast)', () => {
    assert.match(fieldBuilder.text, /git rev-parse HEAD/)
    assert.match(fieldBuilder.text, /"\$ACTUAL_SHA" != "\$FIELD_COMMIT_SHA"/)
  })

  it('7. installs Field dependencies deterministically using npm ci', () => {
    assert.match(fieldBuilder.text, /npm ci --no-audit --no-fund/)
    assert.doesNotMatch(fieldBuilder.text, /\bnpm install\b/)
  })

  it('8. builds Field production bundle using npm run build', () => {
    assert.match(fieldBuilder.text, /npm run build/)
  })

  it('9. verifies Field production artifacts and rejects unreplaced SW placeholders or localhost URLs', () => {
    assert.match(fieldBuilder.text, /test -f \/field-src\/dist\/index\.html/)
    assert.match(fieldBuilder.text, /test -f \/field-src\/dist\/sw\.js/)
    assert.match(fieldBuilder.text, /test -f \/field-src\/dist\/manifest\.webmanifest/)
    assert.match(fieldBuilder.text, /test -f \/field-src\/dist\/offline\.html/)
    assert.match(fieldBuilder.text, /find \/field-src\/dist\/assets -maxdepth 1 -name '\*\.js'/)
    assert.match(fieldBuilder.text, /find \/field-src\/dist\/assets -maxdepth 1 -name '\*\.css'/)
    assert.match(fieldBuilder.text, /const CACHE_VERSION = 'sidandi-field-\[0-9a-f\]\{12\}';/)
    assert.match(fieldBuilder.text, /localhost\|127\\\.0\\\.0\\\.1/)
  })

  it('10. copies only built Field artifacts to /app/dist/field after Main build', () => {
    const mainBuildIdx = runtimeStage.text.indexOf('RUN npm run build && npm prune --omit=dev')
    const copyFieldIdx = runtimeStage.text.indexOf(
      'COPY --from=field-builder /field-src/dist /app/dist/field',
    )
    assert.ok(mainBuildIdx !== -1, 'Missing Main build + prune command in runtime stage')
    assert.ok(copyFieldIdx !== -1, 'Missing COPY --from=field-builder to /app/dist/field')
    assert.ok(
      copyFieldIdx > mainBuildIdx,
      'COPY --from=field-builder must execute after Main npm run build',
    )
    assert.doesNotMatch(
      runtimeStage.text,
      /COPY\s+--from=field-builder\s+\/field-src(?!\/dist\b)/,
      'Must never copy Field source or node_modules into final runtime stage',
    )
  })

  it('11. does not declare or pass GitHub PATs, tokens, or secrets via ARG or ENV', () => {
    const argEnvLines = dockerfile
      .split(/\r?\n/)
      .filter((line) => /^\s*(ARG|ENV)\s+/i.test(line))
      .join('\n')
    assert.doesNotMatch(
      argEnvLines,
      /(GITHUB_TOKEN|GH_TOKEN|PAT|PASSWORD|SECRET|API_KEY|AUTH_TOKEN)/i,
      'Must not expose secret/token variables via ARG or ENV',
    )
    assert.doesNotMatch(dockerfile, /--mount=type=secret/i, 'Public repo requires no BuildKit secret')
  })

  it('12. does not reference floating branches or tags (main/master/latest) for Field checkout', () => {
    assert.doesNotMatch(
      fieldBuilder.text,
      /git\s+(clone|fetch|checkout)[^\n]*\b(main|master|latest|origin\/main)\b/i,
      'Field fetch/checkout must not target floating branch or tag',
    )
  })

  it('13. keeps git, Field source, and Field node_modules out of the final runtime stage', () => {
    assert.doesNotMatch(
      runtimeStage.text,
      /apt-get\s+install[^\n]*\bgit\b/,
      'Final runtime stage must not install git',
    )
    assert.match(runtimeStage.text, /command -v git/)
    assert.match(runtimeStage.text, /test ! -e \/field-src/)
  })

  it('14. preserves existing Main runtime configuration and verifies final /app/dist artifacts', () => {
    assert.match(runtimeStage.text, /libreoffice-writer/)
    assert.match(runtimeStage.text, /fonts-liberation/)
    assert.match(runtimeStage.text, /WORKDIR \/app/)
    assert.match(runtimeStage.text, /COPY package\.json package-lock\.json \.\//)
    assert.match(runtimeStage.text, /RUN npm ci --no-audit --no-fund/)
    assert.match(runtimeStage.text, /test -f \/app\/dist\/index\.html/)
    assert.match(runtimeStage.text, /test -f \/app\/dist\/field\/index\.html/)
    assert.match(runtimeStage.text, /test -f \/app\/dist\/field\/sw\.js/)
    assert.match(runtimeStage.text, /test -f \/app\/dist\/field\/manifest\.webmanifest/)
    assert.match(runtimeStage.text, /chown -R node:node \/app/)
    assert.match(runtimeStage.text, /NODE_ENV=production/)
    assert.match(runtimeStage.text, /TRUST_PROXY=1/)
    assert.match(runtimeStage.text, /HOME=\/tmp/)
    assert.match(runtimeStage.text, /EXPOSE 10000/)
    assert.match(runtimeStage.text, /USER node/)
    assert.match(runtimeStage.text, /HEALTHCHECK[\s\S]*\/api\/health/)
    assert.match(runtimeStage.text, /CMD \["node", "preview-server\.mjs"\]/)
  })
})
