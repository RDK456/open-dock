import { useEffect } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { usePcConnection } from '../connection';

/** `opendock://profile?name=Gaming`, for NFC stickers and shortcuts: opens the deck on that profile. */
export default function ProfileLink() {
  const { name } = useLocalSearchParams<{ name?: string }>();
  const { deckConfig, selectProfile } = usePcConnection();
  useEffect(() => {
    const wanted = typeof name === 'string' ? name.trim().toLowerCase() : '';
    const open = () => router.replace('/');
    if (!deckConfig) {
      // A cold start has no deck yet; give the connection a moment before giving up.
      const timer = setTimeout(open, 6000);
      return () => clearTimeout(timer);
    }
    const profile = deckConfig.profiles.find((item) => item.name.toLowerCase() === wanted);
    if (profile) selectProfile(profile.id);
    open();
  }, [name, deckConfig, selectProfile]);
  return null;
}
