"use client";

import { MenuIcon } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";

import {
  SidebarContent,
  type ConversationSummary,
  type SidebarUser,
} from "@/components/chat/sidebar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

type SidebarProps = {
  initialConversations: ConversationSummary[];
  defaultModel: string;
  user: SidebarUser;
};

// The layout fetches the sidebar once. Each page places the drawer trigger
// in its own header, alongside the title and controls it owns.
const MobileNavContext = createContext<SidebarProps | null>(null);

export function MobileNavProvider({ children, ...props }: SidebarProps & { children: ReactNode }) {
  return <MobileNavContext value={props}>{children}</MobileNavContext>;
}

export function MobileNav() {
  const sidebar = useContext(MobileNavContext);
  const [open, setOpen] = useState(false);
  if (!sidebar) return null;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        render={
          <Button variant="ghost" size="icon" aria-label="Open chats" className="md:hidden">
            <MenuIcon className="size-5" />
          </Button>
        }
      />
      <SheetContent
        side="left"
        showCloseButton={false}
        className="surface-sidebar bg-sidebar text-sidebar-foreground data-[side=left]:w-[86%] max-w-xs gap-0 p-0"
      >
        <SheetTitle className="sr-only">Chats</SheetTitle>
        <SidebarContent {...sidebar} onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}
