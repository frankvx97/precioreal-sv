import { useEffect, useSyncExternalStore } from 'react';
import { api, type Me } from './api';

/** The signed-in person's profile (name, photo, limits), shared by the header avatar and Settings. */
let state: { uid: string; me: Me | null } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let loading: string | null = null;

function load(uid: string) {
  if (loading === uid) return;
  loading = uid;
  api
    .me()
    .then((me) => {
      if (state?.uid === uid) {
        state = { uid, me };
        emit();
      }
    })
    .catch(() => {})
    .finally(() => {
      if (loading === uid) loading = null;
    });
}

export function useMe(uid: string | undefined): Me | null {
  const snap = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
  useEffect(() => {
    if (!uid) return;
    if (state?.uid !== uid) {
      state = { uid, me: null };
      emit();
    }
    load(uid);
  }, [uid]);
  return snap && snap.uid === uid ? snap.me : null;
}

/** After saving the name or photo: every avatar updates at once. */
export function patchMe(patch: Partial<Me>) {
  if (!state?.me) return;
  state = { ...state, me: { ...state.me, ...patch } };
  emit();
}
