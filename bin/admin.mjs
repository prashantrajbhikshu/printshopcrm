#!/usr/bin/env node
/**
 * Offline administration, run on the server by whoever owns the box.
 *
 *   node bin/admin.mjs list-shops
 *   node bin/admin.mjs list-users <shop-slug>
 *   node bin/admin.mjs reset-password <email> [new-password]
 *   node bin/admin.mjs promote <email>
 *   node bin/admin.mjs set-currency <shop-slug|email|--all> <ISO-4217> [locale]
 *
 * This exists because password reset goes out by email, and a fresh self-hosted install has no
 * email configured. Without an offline path, an owner who forgets their password on day two is
 * locked out of their own shop permanently, with their data sitting right there on the disk.
 *
 * Anyone who can run this already has filesystem access to every shop's database, so it grants no
 * privilege they didn't have. It just makes recovery a command instead of a SQLite session.
 *
 * Point PSC_DB at the same path the server uses, or run it from the app directory with the same
 * .env the service uses:
 *   PSC_DB=/var/lib/printshopcrm/printshop.db node bin/admin.mjs list-shops
 */
import { randomBytes } from 'node:crypto'

process.env.PSC_AUTH = '1' // the control-plane tables only exist in multi-tenant mode

const [cmd, ...args] = process.argv.slice(2)

const die = (msg) => { console.error(`\n  ${msg}\n`); process.exit(1) }
const ok = (msg) => console.log(`  ${msg}`)

function usage() {
  console.log(`
  PrintShopCRM admin

    node bin/admin.mjs list-shops
        Every shop in this install, with its owner.

    node bin/admin.mjs list-users <shop-slug>
        Everyone who can sign in to that shop, and their role.

    node bin/admin.mjs reset-password <email> [new-password]
        Set a password directly, no email needed. Generates a strong one if you omit it.
        This is the way out of a lockout.

    node bin/admin.mjs promote <email>
        Make an existing member an owner. For when the only owner has left.

    node bin/admin.mjs set-currency <shop-slug|owner-email|--all> <ISO-4217> [locale]
        Set a shop's currency (and number/date format) where every screen and PDF read it.
        For a shop that has been invoicing in the wrong currency: Settings → Shop does the same
        thing once someone can sign in. NPR picks Nepal's own format (Rs, lakh grouping) unless
        a locale is given.  e.g.  set-currency rebel-ink-press NPR

    node bin/admin.mjs create-shop <shop-name> <email> [password]
        Make a shop from the shell. The public signup form REFUSES the address in
        PSC_ADMIN_EMAIL — otherwise whoever registers it first owns the whole install —
        so this is how the operator creates their own shop. Generates a password if you
        omit it. Works for any address, not just the admin one.

  Database: ${process.env.PSC_DB || '(default: ./data/printshop.db)'}
  Set PSC_DB to the path your server uses, or run with the service's .env.
`)
}

if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { usage(); process.exit(0) }

// Imported after PSC_AUTH is set — the module opens the control database on import.
const T = await import('../lib/tenants.mjs')

/** A password that satisfies any sane policy and is safe to read over the phone. */
const strongPassword = () => `psc-${randomBytes(9).toString('base64url')}`

switch (cmd) {
  case 'list-shops': {
    const slugs = T.activeTenantSlugs()
    /**
     * Never answer a configuration failure with a business answer.
     *
     * Every npm script here is `--env-file-if-exists=.env`, and Node reports an UNREADABLE .env
     * exactly as it reports a missing one — "`.env not found. Continuing without it.`", exit 0.
     * INSTALL.md mandates a 0600 .env owned by the service account, gives the lockout-recovery
     * command with no `sudo -u`, and then lists that very line under "Not an error". So on a live
     * server with 22 shops on the disk, the documented way out of a lockout answered "No shops
     * yet. Someone needs to sign up first." — which reads as a fact about the business.
     *
     * Say which database was read, and how to read the right one.
     */
    if (!slugs.length) {
      const ctl = process.env.PSC_CONTROL_DB || `${(process.env.PSC_DB || 'data/printshop.db').replace(/[^/]*$/, '')}control.db`
      die(`No shops in ${ctl}.\n`
        + `  PSC_DB is ${process.env.PSC_DB ? `set to ${process.env.PSC_DB}` : 'UNSET, so this is the built-in default path'}.\n`
        + '  If you expected shops here, this is the wrong database — or .env was not readable,\n'
        + '  which Node reports as ".env not found" and then carries on with defaults.\n'
        + '  Run it as the account that owns the file:\n'
        + '    sudo -u printshopcrm npm run admin -- list-shops')
    }
    console.log()
    for (const slug of slugs) {
      const t = T.getTenantBySlug(slug)
      if (!t) continue
      const members = T.listMembers(t.id)
      const owner = members.find((m) => m.role === 'owner')
      ok(`${slug.padEnd(24)} ${String(t.shop_name || '').padEnd(28)} ${owner?.email || '(no owner!)'}  [${members.length} user${members.length === 1 ? '' : 's'}]`)
    }
    console.log()
    break
  }

  case 'list-users': {
    const slug = args[0] || die('Which shop? Run list-shops to see the slugs.')
    const t = T.getTenantBySlug(slug) || die(`No shop with slug "${slug}".`)
    const members = T.listMembers(t.id)
    if (!members.length) die(`"${slug}" has no members — this shop cannot be signed in to. Use reset-password to recreate the owner.`)
    console.log()
    for (const m of members) ok(`${String(m.email).padEnd(34)} ${String(m.role).padEnd(9)} ${m.status || 'active'}`)
    console.log()
    break
  }

  case 'reset-password': {
    const email = (args[0] || '').trim().toLowerCase() || die('Which email? e.g. node bin/admin.mjs reset-password owner@shop.com')
    const member = T.getMemberByEmail(email)
    if (!member) {
      const shops = T.activeTenantSlugs().length
      die(`No account for "${email}".${shops ? ' Run list-shops, then list-users <slug> to see the real addresses.' : ' There are no shops in this database — check PSC_DB points where you think it does.'}`)
    }
    const password = args[1] || strongPassword()
    if (password.length < T.MIN_PASSWORD) die(`Password must be at least ${T.MIN_PASSWORD} characters.`)

    await T.setMemberPassword(member.id, password)
    // Owners historically also carried a password on the tenant row; keep the two in step so an
    // older login path can't still accept the previous password.
    if (member.role === 'owner') await T.setPassword(member.tenant_id, password)

    const shop = T.getTenantById(member.tenant_id)
    console.log()
    ok(`Password set for ${email} (${shop?.shop_name || 'unknown shop'}, role ${member.role})`)
    ok('')
    ok(`    ${password}`)
    ok('')
    ok(args[1] ? 'Sign in with the password you supplied.' : 'Copy it now — it is not stored anywhere in readable form.')
    // setMemberPassword deletes every session for this member — deliberately, so a compromised
    // one dies with the password. This line used to claim the opposite.
    ok('Every existing session for this account has been signed out.')
    console.log()
    break
  }

  case 'create-shop': {
    const name = (args[0] || '').trim() || die('What is the shop called?  create-shop "Ace Prints" ops@example.com')
    const email = (args[1] || '').trim().toLowerCase() || die('Which email owns it?')
    const pw = args[2] || strongPassword()
    if (T.getMemberByEmail(email)) die(`"${email}" already has an account. Use reset-password to get back into it.`)
    const t = await T.createTenant({ shop_name: name, owner_name: name, owner_email: email, password: pw })
    console.log()
    ok(`Created ${t.shop_name}  (slug: ${t.slug})`)
    ok(`Owner:    ${email}`)
    ok(`Password: ${pw}`)
    console.log()
    break
  }

  case 'set-currency': {
    /**
     * The one settings change that cannot be made by seeding.
     *
     * SETTING_DEFAULTS is INSERT OR IGNORE, so an existing shop keeps the USD row it was created
     * with for ever — correct for an upgrade, and the reason a shop that has quoted in the wrong
     * currency has no way out of it from the shell. Settings → Shop fixes it for anyone who can
     * sign in; this is for the install whose owner wants it done on the box, and it validates
     * exactly what PUT /api/settings validates, so a typo cannot land in the row every invoice is
     * formatted through.
     */
    const target = (args[0] || '').trim() || die('Which shop? A slug, an owner email, or --all. Run list-shops to see the slugs.')
    const currency = (args[1] || '').trim() || die('Which currency? An ISO 4217 code, e.g. NPR.')
    const locale = (args[2] || '').trim()
    const dbm = await import('../lib/db.mjs')
    const all = T.activeTenantSlugs().map((slug) => T.getTenantBySlug(slug)).filter(Boolean)
    const shops = target === '--all' ? all : [T.getTenantBySlug(target) || T.getTenantByEmail(target)].filter(Boolean)
    // A plain self-hosted install has no multi-tenant registry at all — one shop, one database, no
    // PSC_AUTH. `--all` there means "the shop this database is", not "nothing found".
    if (!shops.length) {
      if (!all.length && target === '--all') {
        let done
        try { done = dbm.setShopMoney({ currency, locale }) }
        catch (e) { die(String(e && e.message)) }
        console.log()
        ok(`This install's shop → ${done.currency} / ${done.locale}   (${dbm.DB_PATH})`)
        ok('')
        ok('Every screen, PDF, email and customer page now writes money this way. Restart is not needed.')
        console.log()
        break
      }
      die(`No shop matches "${target}". Run list-shops to see the slugs and owners.`)
    }
    console.log()
    for (const t of shops) {
      let done
      try {
        done = T.withTenant(t.slug, () => dbm.setShopMoney({ currency, locale }))
      } catch (e) {
        // Never leave the operator thinking it worked because the loop moved on.
        die(`${t.slug}: ${String(e && e.message)}`)
      }
      ok(`${String(t.slug).padEnd(24)} ${String(t.shop_name || '').padEnd(28)} → ${done.currency} / ${done.locale}`)
    }
    ok('')
    ok('Every screen, PDF, email and customer page now writes money this way. Restart is not needed.')
    console.log()
    break
  }

  case 'promote': {
    const email = (args[0] || '').trim().toLowerCase() || die('Which email?')
    const member = T.getMemberByEmail(email) || die(`No account for "${email}".`)
    if (member.role === 'owner') die(`${email} is already an owner.`)
    T.updateMember(member.tenant_id, member.id, { role: 'owner' })
    console.log()
    ok(`${email} is now an owner of ${T.getTenantById(member.tenant_id)?.shop_name || 'the shop'}.`)
    console.log()
    break
  }

  default:
    console.error(`\n  Unknown command "${cmd}".`)
    usage()
    process.exit(1)
}

process.exit(0)
