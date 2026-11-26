'use client';

import {
  IconArrowsSplit,
  IconBolt,
  IconHome,
  IconInbox,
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
} from '@/components/ui/sidebar';

// Each page is added here when it exists.
const PAGES = [
  { href: '/', label: 'Overview', Icon: IconHome },
  { href: '/events', label: 'Events', Icon: IconInbox },
  { href: '/deliveries', label: 'Deliveries', Icon: IconSend },
  { href: '/destinations', label: 'Destinations', Icon: IconTarget },
  { href: '/sources', label: 'Sources', Icon: IconBolt },
  { href: '/routes', label: 'Routes', Icon: IconArrowsSplit },
] as const;

/** A detail page belongs to its list. */
const isIn = (pathname: string, href: string) =>
  pathname === href || (href !== '/' && pathname.startsWith(`${href}/`));

export function AppSidebar() {
  const pathname = usePathname();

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
                      isActive={isIn(pathname, href)}
                      render={
                        <Link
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
