import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';

type Env = Awaited<ReturnType<typeof setup>>;

/** The sharing rules from docs/SPEC.md §5, exercised end to end against a real database. */
describe('permissions', () => {
  let env: Env;
  beforeAll(async () => {
    env = await setup();
  });
  afterAll(async () => env.close());

  const roleOf = async (auth: Parameters<Env['fresh']>[0] | null, slug: string) => {
    const ctx = await env.permissions.context(auth ? env.fresh(auth) : null);
    return env.permissions.pageRole(ctx, (await env.pages.findBySlug(slug))!);
  };

  const feedSlugs = async (auth: Parameters<Env['fresh']>[0] | null, scope: 'all' | 'mine' | 'shared' = 'all', extra: object = {}) => {
    const ctx = await env.permissions.context(auth ? env.fresh(auth) : null);
    const feed = await env.pages.feed(ctx, { scope, sort: 'title', limit: 200, offset: 0, tagIds: [], ...extra });
    return feed.pages.map((p) => p.slug).sort();
  };

  it('creator owns their page; strangers have no role', async () => {
    const alice = await env.user('alice');
    const bob = await env.user('bob');
    await env.page(alice, 'p-basic');
    expect(await roleOf(alice, 'p-basic')).toBe('owner');
    expect(await roleOf(bob, 'p-basic')).toBeNull();
    expect(await roleOf(null, 'p-basic')).toBeNull();
  });

  it('admins are owners of everything', async () => {
    const owner = await env.user('owner1');
    const admin = await env.user('root', 'admin');
    await env.page(owner, 'p-admin');
    expect(await roleOf(admin, 'p-admin')).toBe('owner');
  });

  it('feed: public for everyone; unlisted/password/private only through grants', async () => {
    const o = await env.user('feedowner');
    const viewer = await env.user('feedviewer');
    const stranger = await env.user('feedstranger');
    const pub = await env.page(o, 'f-public', { visibility: 'public' });
    const unl = await env.page(o, 'f-unlisted', { visibility: 'unlisted' });
    await env.page(o, 'f-private');
    await env.page(o, 'f-password', { visibility: 'password' });
    void pub;
    const octx = await env.permissions.context(env.fresh(o));
    await env.grants.create(octx, env.fresh(o), { resourceType: 'page', resourceId: unl.id, role: 'viewer', userId: viewer.user.id });

    const anon = await feedSlugs(null);
    expect(anon).toContain('f-public');
    expect(anon).not.toContain('f-unlisted');
    expect(anon).not.toContain('f-private');

    const v = await feedSlugs(viewer);
    expect(v).toContain('f-public');
    expect(v).toContain('f-unlisted');
    expect(v).not.toContain('f-private');
    expect(v).not.toContain('f-password');
    expect(await feedSlugs(viewer, 'shared')).toEqual(['f-unlisted']);

    const s = await feedSlugs(stranger);
    expect(s).toContain('f-public');
    expect(s).not.toContain('f-unlisted');

    const mine = await feedSlugs(o, 'mine');
    expect(mine).toEqual(expect.arrayContaining(['f-public', 'f-unlisted', 'f-private', 'f-password']));
  });

  it('folder grants pass down to subfolders and their pages, for viewers and owners alike', async () => {
    const o = await env.user('fo');
    const v = await env.user('fv');
    const w = await env.user('fw');
    const top = await env.folders.create(env.fresh(o), 'Reports', null);
    const sub = await env.folders.create(env.fresh(o), '2026', top.id);
    await env.page(o, 'f-deep', { folderId: sub.id });

    const octx = await env.permissions.context(env.fresh(o));
    await env.grants.create(octx, env.fresh(o), { resourceType: 'folder', resourceId: top.id, role: 'viewer', userId: v.user.id });
    await env.grants.create(octx, env.fresh(o), { resourceType: 'folder', resourceId: top.id, role: 'owner', userId: w.user.id });

    expect(await roleOf(v, 'f-deep')).toBe('viewer');
    expect(await roleOf(w, 'f-deep')).toBe('owner');
    const vctx = await env.permissions.context(env.fresh(v));
    expect(env.permissions.folderRole(vctx, sub.id)).toBe('viewer');
  });

  it('page access shows folders and tags it lives in, but only the pages the user can see', async () => {
    const o = await env.user('vo');
    const v = await env.user('vv');
    const folder = await env.folders.create(env.fresh(o), 'Shared folder', null);
    const tag = await env.tags.create(env.fresh(o), { name: 'docs' });
    const abc = await env.page(o, 'v-abc', { folderId: folder.id, tagIds: [tag.id] });
    await env.page(o, 'v-qwe', { folderId: folder.id, tagIds: [tag.id] });

    const octx = await env.permissions.context(env.fresh(o));
    await env.grants.create(octx, env.fresh(o), { resourceType: 'page', resourceId: abc.id, role: 'viewer', userId: v.user.id });

    const vctx = await env.permissions.context(env.fresh(v));
    const folders = await env.folders.list(vctx);
    expect(folders.map((f) => f.name)).toContain('Shared folder');
    expect(folders.find((f) => f.id === folder.id)?.role).toBeNull();
    const tags = await env.tags.list(vctx);
    expect(tags.map((t) => t.name)).toContain('docs');

    expect(await feedSlugs(v, 'all', { folderId: folder.id })).toEqual(['v-abc']);
    expect(await feedSlugs(v, 'all', { tagIds: [tag.id] })).toEqual(['v-abc']);
    // Seeing the folder does not grant the folder.
    expect(await roleOf(v, 'v-qwe')).toBeNull();
  });

  it('tag grants give access to every page with the tag; removing the grant takes it away (unless granted directly)', async () => {
    const o = await env.user('to');
    const v = await env.user('tv');
    const tag = await env.tags.create(env.fresh(o), { name: 'handbook' });
    await env.page(o, 't-one', { tagIds: [tag.id] });
    const two = await env.page(o, 't-two', { tagIds: [tag.id] });

    const octx = await env.permissions.context(env.fresh(o));
    const tagGrant = await env.grants.create(octx, env.fresh(o), { resourceType: 'tag', resourceId: tag.id, role: 'viewer', userId: v.user.id });
    await env.grants.create(octx, env.fresh(o), { resourceType: 'page', resourceId: two.id, role: 'viewer', userId: v.user.id });

    expect(await roleOf(v, 't-one')).toBe('viewer');
    expect(await roleOf(v, 't-two')).toBe('viewer');

    await env.grants.remove(await env.permissions.context(env.fresh(o)), env.fresh(o), tagGrant.id);
    expect(await roleOf(v, 't-one')).toBeNull();
    expect(await roleOf(v, 't-two')).toBe('viewer');
  });

  it('moving pages into a folder or tag needs ownership of both', async () => {
    const o = await env.user('mo');
    const other = await env.user('mother');
    const theirFolder = await env.folders.create(env.fresh(other), 'Theirs', null);
    const theirTag = await env.tags.create(env.fresh(other), { name: 'their-tag' });
    const page = await env.page(o, 'm-page');
    const ctx = await env.permissions.context(env.fresh(o));
    await expect(env.pages.setFolder(ctx, page, theirFolder.id)).rejects.toThrow(/owner/i);
    await expect(env.pages.addTag(ctx, page, theirTag.id)).rejects.toThrow(/owner/i);
    await expect(env.page(o, 'm-page2', { folderId: theirFolder.id })).rejects.toThrow(/owner/i);
  });

  it('deleting a folder moves its pages and subfolders up and removes its grants', async () => {
    const o = await env.user('do');
    const v = await env.user('dv');
    const parent = await env.folders.create(env.fresh(o), 'Parent', null);
    const doomed = await env.folders.create(env.fresh(o), 'Doomed', parent.id);
    const child = await env.folders.create(env.fresh(o), 'Child', doomed.id);
    const page = await env.page(o, 'd-page', { folderId: doomed.id });
    const octx = await env.permissions.context(env.fresh(o));
    await env.grants.create(octx, env.fresh(o), { resourceType: 'folder', resourceId: doomed.id, role: 'viewer', userId: v.user.id });
    expect(await roleOf(v, 'd-page')).toBe('viewer');

    await env.folders.remove(env.fresh(o), doomed.id);
    expect((await env.pages.findBySlug('d-page'))!.folderId).toBe(parent.id);
    const ctx = await env.permissions.context(env.fresh(o));
    expect(ctx.folders.get(child.id)?.parentId).toBe(parent.id);
    expect(ctx.folders.get(child.id)?.path).toBe(`/${parent.id}/${child.id}/`);
    expect(await roleOf(v, 'd-page')).toBeNull();
    void page;
  });

  it("a folder can't be moved inside itself", async () => {
    const o = await env.user('cyc');
    const a = await env.folders.create(env.fresh(o), 'A', null);
    const b = await env.folders.create(env.fresh(o), 'B', a.id);
    await expect(env.folders.update(env.fresh(o), a.id, { parentId: b.id })).rejects.toThrow(/inside itself/);
  });

  it('pending email grants activate when the account appears', async () => {
    const o = await env.user('po');
    const page = await env.page(o, 'pending-page');
    const octx = await env.permissions.context(env.fresh(o));
    const g = await env.grants.create(octx, env.fresh(o), { resourceType: 'page', resourceId: page.id, role: 'viewer', email: 'newbie@example.com' });
    expect(g.pendingEmail).toBe('newbie@example.com');
    const newbie = await env.user('newbie');
    await env.grants.activatePending(newbie.user);
    expect(await roleOf(newbie, 'pending-page')).toBe('viewer');
  });

  it('the last direct owner cannot be removed', async () => {
    const o = await env.user('lo');
    const page = await env.page(o, 'last-owner');
    const ctx = await env.permissions.context(env.fresh(o));
    const list = await env.grants.list(ctx, 'page', page.id);
    await expect(env.grants.remove(ctx, env.fresh(o), list[0]!.id)).rejects.toThrow(/another owner/);
  });
});
