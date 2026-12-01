import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb } from '@/lib/db/__tests__/fake-db';

let fake = createFakeDb();
vi.mock('@/lib/db/client', () => ({ db: () => fake.client }));

const store = await import('../store');

beforeEach(() => {
  fake = createFakeDb();
});

describe('product-group settings', () => {
  it('starts empty', async () => {
    expect(await store.getCategoryTypes()).toEqual({});
  });

  it('sets several categories at once and keeps the others', async () => {
    expect(await store.setCategoryTypes({ 21: 'OTHER', 11: 'HIDDEN' })).toEqual({ 11: 'HIDDEN', 21: 'OTHER' });
    expect(await store.setCategoryTypes({ 22: 'CAR' })).toEqual({ 11: 'HIDDEN', 21: 'OTHER', 22: 'CAR' });
    expect(await store.getCategoryTypes()).toEqual({ 11: 'HIDDEN', 21: 'OTHER', 22: 'CAR' });
  });

  it('drops a choice with null so the category follows its name again', async () => {
    await store.setCategoryTypes({ 21: 'OTHER', 11: 'HIDDEN' });
    expect(await store.setCategoryTypes({ 11: null, 99: null })).toEqual({ 21: 'OTHER' });
  });

  it('never stores an unknown choice or a non-numeric id', async () => {
    const saved = await store.setCategoryTypes({ 21: 'OTHER', abc: 'CAR', 23: 'BATTERY' as never });
    expect(saved).toEqual({ 21: 'OTHER' });
  });

  it('leaves the rest of the admin settings untouched', async () => {
    const zone = await store.upsertZone({ name: 'เหนือ', provinces: ['จังหวัดเชียงใหม่'] });
    await store.setCategoryTypes({ 21: 'OTHER' });
    expect((await store.getZone(zone.id))?.provinces).toEqual(['จังหวัดเชียงใหม่']);
  });
});

describe('normalizeAdmin', () => {
  it('fills categoryTypes for older documents and cleans stored junk', () => {
    expect(store.normalizeAdmin({}).categoryTypes).toEqual({});
    expect(store.normalizeAdmin({ categoryTypes: { 21: 'OTHER', 5: 'NOPE' } as never }).categoryTypes).toEqual({ 21: 'OTHER' });
  });
});
