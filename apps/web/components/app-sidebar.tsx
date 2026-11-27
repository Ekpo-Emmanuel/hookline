'use client';

import {
  IconArrowsSplit,
  IconBolt,
  IconHome,
  IconInbox,
  IconKey,
  IconSend,
  IconTarget,
} from '@tabler/icons-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';

// Each page is added here when it exists.
const PAGES = [
  { href: '/', label: 'Overview', Icon: IconHome },
  { href: '/events', label: 'Events', Icon: IconInbox },
  { href: '/deliveries', label: 'Deliveries', Icon: IconSend },
  { href: '/destinations', label: 'Destinations', Icon: IconTarget },
  { href: '/sources', label: 'Sources', Icon: IconBolt },
  { href: '/routes', label: 'Routes', Icon: IconArrowsSplit },
  { href: '/api-keys', label: 'API keys', Icon: IconKey },
] as const;

/** A detail page belongs to its list. */
const isIn = (pathname: string, href: string) =>
  pathname === href || (href !== '/' && pathname.startsWith(`${href}/`));

export function AppSidebar() {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();

  return (
    <Sidebar>
      <SidebarHeader className="px-4 py-3 text-sm font-semibold">Hookline</SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label="Main">
              <SidebarMenu>
                {PAGES.map(({ href, label, Icon }) => (
                  <SidebarMenuItem key={href}>
                    <SidebarMenuButton
                      // On a phone the sidebar covers the page, so it closes on the way.
                      onClick={() => {
                        setOpenMobile(false);
                      }}
                      isActive={isIn(pathname, href)}
                      render={
                        <Link
                          prefetch={false}
                          href={href}
                          aria-current={isIn(pathname, href) ? 'page' : undefined}
                        />
                      }
                    >
                      <Icon aria-hidden />
                      <span>{label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}
