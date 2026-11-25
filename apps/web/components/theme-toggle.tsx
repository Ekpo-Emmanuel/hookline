'use client';

import { IconMoon, IconSun } from '@tabler/icons-react';
import { useTheme } from 'next-themes';
import { Button } from '@/components/ui/button';

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();

  return (
    // Both icons are rendered and CSS picks one, because the server does not know the
    // theme. The label stays the same for the same reason.
    <Button
      variant="outline"
      size="icon"
      aria-label="Toggle dark mode"
      onClick={() => {
        setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
      }}
    >
      <IconSun aria-hidden className="dark:hidden" />
      <IconMoon aria-hidden className="hidden dark:block" />
    </Button>
  );
}
