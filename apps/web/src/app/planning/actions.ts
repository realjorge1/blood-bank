'use server';

import { revalidatePath } from 'next/cache';
import { apiPost } from '@/lib/data/api';

export async function persistPlanning(kind: 'limits' | 'runs', value: unknown) {
  try {
    await apiPost(
      kind === 'limits' ? '/inventory/planning/limits' : '/inventory/planning/runs',
      value,
      { idempotencyKey: crypto.randomUUID() },
    );
  } catch {
    return false;
  }
  revalidatePath('/', 'layout');
  return true;
}
