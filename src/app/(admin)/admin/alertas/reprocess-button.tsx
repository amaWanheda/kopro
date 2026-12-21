"use client";

import { Loader2, RefreshCw } from "lucide-react";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";

import { reprocessPaymentAlertAction } from "./actions";

export function ReprocessButton({ projectId, alertId }: { projectId: string; alertId: string }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        size="sm"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await reprocessPaymentAlertAction(projectId, { alertId });
            setMessage(result.ok ? { ok: true, text: result.data } : { ok: false, text: result.error });
          })
        }
      >
        {pending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Reprocesar
      </Button>
      {message ? (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
