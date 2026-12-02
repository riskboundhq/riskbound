"use client";

import { useState, type ReactElement, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

// Asks before an action that stops something or changes what is live. The
// form inside holds the fields (`children`) and submits them to `action`,
// then the dialog closes.
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirm,
  destructive = false,
  action,
  pending,
  children,
}: {
  trigger: ReactElement;
  title: ReactNode;
  description: ReactNode;
  confirm: string;
  destructive?: boolean;
  action: (form: FormData) => void;
  pending: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={trigger} />
      <AlertDialogContent>
        <form
          action={async (form) => {
            await action(form);
            setOpen(false);
          }}
          className="grid gap-4"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {children}
          <AlertDialogFooter>
            <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
            <Button
              type="submit"
              variant={destructive ? "destructive" : undefined}
              disabled={pending}
            >
              {confirm}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
