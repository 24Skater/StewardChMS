/** The upgrade turns every saved mail account off until someone checks it. */
import { describe, it, expect, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { readFileSync } from 'node:fs'

const db = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)
const migration = () =>
  readFileSync(
    new URL('../../prisma/migrations/20261223000000_reset_email_provider/migration.sql', import.meta.url),
    'utf8'
  )

afterAll(() => db.$disconnect())

/** Runs inside a transaction that is always rolled back: other suites need exactly one church. */
async function rolledBack(work: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<void>) {
  const undo = new Error('undo')
  await expect(
    db.$transaction(async (tx) => {
      await work(tx)
      throw undo
    })
  ).rejects.toBe(undo)
}

describe('the mail provider migration', () => {
  withDb('sets every saved provider to none and keeps the rest', async () => {
    await rolledBack(async (tx) => {
      await tx.setting.deleteMany({ where: { category: 'email' } })
      const churches = ['smtp', 'sendgrid', 'none'].map((provider, i) => ({ provider, orgId: `migration-org-${i}` }))
      for (const { provider, orgId } of churches) {
        await tx.org.create({ data: { id: orgId, slug: orgId, name: orgId } })
        await tx.setting.createMany({
          data: [
            { orgId, category: 'email', key: 'provider', value: provider },
            { orgId, category: 'email', key: 'smtp_host', value: 'mail.example.org' },
            { orgId, category: 'other', key: 'provider', value: 'smtp' },
          ],
        })
      }

      await tx.$executeRawUnsafe(migration())

      const rows = await tx.setting.findMany({ where: { orgId: { in: churches.map((c) => c.orgId) } } })
      const values = (category: string, key: string) =>
        rows.filter((r) => r.category === category && r.key === key).map((r) => r.value)
      expect(values('email', 'provider')).toEqual(['none', 'none', 'none'])
      expect(values('email', 'smtp_host')).toEqual(Array(3).fill('mail.example.org'))
      expect(values('other', 'provider')).toEqual(Array(3).fill('smtp'))
    })
  })

  withDb('runs with nothing saved', async () => {
    await rolledBack(async (tx) => {
      await tx.setting.deleteMany({ where: { category: 'email' } })
      expect(await tx.$executeRawUnsafe(migration())).toBe(0)
    })
  })
})
