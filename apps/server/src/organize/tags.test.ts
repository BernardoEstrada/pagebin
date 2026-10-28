import { createTagSchema } from '@pagebin/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';

type Env = Awaited<ReturnType<typeof setup>>;

describe('tag icon and color', () => {
  let env: Env;
  beforeAll(async () => {
    env = await setup();
  });
  afterAll(async () => env.close());

  it('stores icon and color, shows them on pages, and clears them with null', async () => {
    const o = await env.user('tag-owner');
    const tag = await env.tags.create(env.fresh(o), { name: 'Launch', icon: 'rocket', color: '#3b82f6' });
    expect(tag).toMatchObject({ icon: 'rocket', color: '#3b82f6', role: 'owner' });

    await env.page(o, 't-icon', { tagIds: [tag.id] });
    const ctx = await env.permissions.context(env.fresh(o));
    const feed = await env.pages.feed(ctx, { scope: 'all', sort: 'title', limit: 10, offset: 0, tagIds: [] });
    expect(feed.pages[0]!.tags).toEqual([{ id: tag.id, name: 'Launch', icon: 'rocket', color: '#3b82f6' }]);

    await env.tags.update(env.fresh(o), tag.id, { icon: 'apple-core' });
    let listed = (await env.tags.list(await env.permissions.context(env.fresh(o)))).find(
      (t) => t.id === tag.id,
    );
    expect(listed).toMatchObject({ icon: 'apple-core', color: '#3b82f6' });

    await env.tags.update(env.fresh(o), tag.id, { icon: null, color: null });
    listed = (await env.tags.list(await env.permissions.context(env.fresh(o)))).find((t) => t.id === tag.id);
    expect(listed).toMatchObject({ icon: null, color: null });
  });

  it('validates icon names and colors', () => {
    expect(createTagSchema.parse({ name: 'x', color: '#AABBCC', icon: 'trash-2' })).toMatchObject({
      color: '#aabbcc',
      icon: 'trash-2',
    });
    expect(createTagSchema.safeParse({ name: 'x', icon: 'Rocket' }).success).toBe(false);
    expect(createTagSchema.safeParse({ name: 'x', icon: '<svg>' }).success).toBe(false);
    expect(createTagSchema.safeParse({ name: 'x', color: 'red' }).success).toBe(false);
    expect(createTagSchema.safeParse({ name: 'x', color: 'var(--x)' }).success).toBe(false);
  });
});
