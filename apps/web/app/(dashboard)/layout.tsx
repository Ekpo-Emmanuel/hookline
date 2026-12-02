import { AppSidebar } from '@/components/app-sidebar';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { currentUser } from '@/lib/auth';
import { logout } from './actions';

/** The frame around every signed-in page. It protects nothing: each page does that. */
export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // For the label only.
  const user = await currentUser();

  return (
    <SidebarProvider>
      <AppSidebar />
      {/* SidebarInset is the <main> element. */}
      {/* min-w-0: without it, a wide table or a long name widens the whole page. */}
      <SidebarInset className="min-w-0">
        <header className="flex items-center gap-2 border-b px-4 py-2">
          <SidebarTrigger />
          {user?.localDev && (
            <p className="rounded-md border-2 border-dashed border-destructive px-2 py-0.5 text-xs font-semibold">
              Local developer session
            </p>
          )}
          <div className="ml-auto flex items-center gap-2">
            <ThemeToggle />
            <form action={logout}>
              <Button type="submit" variant="outline">
                Sign out
              </Button>
            </form>
          </div>
        </header>
        <div className="p-4">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
