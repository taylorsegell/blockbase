"use client";

import * as React from "react";
import { motion, useReducedMotion, type HTMLMotionProps } from "framer-motion";
import { cva, type VariantProps } from "class-variance-authority";
import { useWebHaptics } from "web-haptics/react";
import type { HapticInput, TriggerOptions } from "web-haptics";
import { cn } from "@/lib/utils";

const bjorkButtonVariants = cva(
  "inline-flex shrink-0 transform-gpu items-center justify-center gap-2 whitespace-nowrap rounded-[var(--arkitect-radius-field)] text-sm font-medium tracking-[-0.01em] outline-none backdrop-blur-[var(--arkitect-field-blur)] transition-[background-color,border-color,color,box-shadow,opacity] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-[color:var(--arkitect-accent)]/45 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--arkitect-ring-offset)] disabled:pointer-events-none disabled:opacity-35 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border border-transparent bg-[var(--arkitect-field)] text-[color:var(--arkitect-text)] shadow-[var(--arkitect-shadow-surface)] hover:bg-[var(--arkitect-surface-hover)]",
        secondary:
          "border border-[color:var(--arkitect-border)] bg-[var(--arkitect-surface-active)] text-[color:var(--arkitect-text)] shadow-[var(--arkitect-shadow-soft)] hover:bg-[var(--arkitect-surface-hover)]",
        outline:
          "border border-[color:var(--arkitect-border)] bg-[var(--arkitect-field-inset)] text-[color:var(--arkitect-text-strong)] shadow-[var(--arkitect-shadow-soft)] hover:border-[color:var(--arkitect-border-strong)] hover:bg-[var(--arkitect-surface)] hover:text-[color:var(--arkitect-text)]",
        ghost:
          "border border-transparent bg-transparent text-[color:var(--arkitect-text-muted)] hover:bg-[var(--arkitect-surface-hover)] hover:text-[color:var(--arkitect-text)]",
        quiet:
          "border border-transparent bg-[var(--arkitect-field-muted)] text-[color:var(--arkitect-text-soft)] hover:bg-[var(--arkitect-surface-hover)] hover:text-[color:var(--arkitect-text-medium)]",
        accent:
          "arkitect-layered-button-accent tracking-tight text-[color:var(--arkitect-control-contrast)]",
        destructive:
          "border border-[color:var(--arkitect-border)] text-destructive hover:bg-[var(--arkitect-field-inset)]",
        raised:
          "arkitect-layered-button-raised tracking-tight",
      },
      size: {
        sm: "h-8 px-3 text-xs has-[>svg:first-child]:pl-2.5 has-[>svg:last-child]:pr-2.5",
        md: "h-[45px] px-4 has-[>svg:first-child]:pl-3.5 has-[>svg:last-child]:pr-3.5",
        lg: "h-12 px-5 text-[15px] has-[>svg:first-child]:pl-4.5 has-[>svg:last-child]:pr-4.5",
        icon: "size-[45px] p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  },
);

export interface ArkitectButtonProps
  extends Omit<HTMLMotionProps<"button">, "ref" | "size">,
    VariantProps<typeof bjorkButtonVariants> {
  haptics?: boolean;
  hapticPattern?: HapticInput;
  hapticOptions?: TriggerOptions;
}

export function ArkitectButton({
  className,
  variant,
  size,
  disabled,
  haptics = true,
  hapticPattern = "light",
  hapticOptions,
  onPointerDown,
  tabIndex,
  ...props
}: ArkitectButtonProps) {
  const shouldReduceMotion = useReducedMotion();
  const { trigger } = useWebHaptics();

  const handlePointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (!disabled && haptics) {
        void trigger(hapticPattern, hapticOptions);
      }

      onPointerDown?.(event);
    },
    [disabled, hapticOptions, hapticPattern, haptics, onPointerDown, trigger],
  );

  return (
    <motion.button
      data-slot="arkitect-button"
      data-variant={variant ?? "default"}
      data-size={size ?? "md"}
      className={cn(bjorkButtonVariants({ variant, size, className }))}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      whileHover={disabled || shouldReduceMotion ? undefined : { scale: 1.05 }}
      whileTap={disabled || shouldReduceMotion ? undefined : { scale: 0.95 }}
      transition={{ type: "spring", stiffness: 400, damping: 25 }}
      tabIndex={tabIndex ?? 0}
      {...props}
    />
  );
}

export { bjorkButtonVariants };
