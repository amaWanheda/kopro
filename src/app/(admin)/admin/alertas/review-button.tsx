"use client";

import { Check, Loader2 } from "lucide-react";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";

import { reviewPaymentAlertAction } from "./actions";

export function ReviewAlertButton({ projectId, alertId }: { projectId: string; alertId: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await reviewPaymentAlertAction(projectId, { alertId });
            setError(result.ok ? null : result.error);
          })
        }
      >
        {pending ? <Loader2 className="animate-spin" /> : <Check />} Marcar como revisada
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
