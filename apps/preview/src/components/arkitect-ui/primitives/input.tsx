"use client";

import * as React from "react";
import { motion, useReducedMotion, type HTMLMotionProps } from "framer-motion";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const bjorkInputVariants = cva(
  "flex w-full min-w-0 rounded-[var(--arkitect-radius-field)] border-0 bg-[var(--arkitect-field)] text-[color:var(--arkitect-text)] outline-none backdrop-blur-[var(--arkitect-field-blur)] transition-[background-color,border-color,box-shadow,opacity,transform] duration-200 file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-[color:var(--arkitect-text-soft)] selection:bg-[color:var(--arkitect-control-accent)]/30 selection:text-[color:var(--arkitect-text)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-35 focus-visible:ring-2 focus-visible:ring-[color:var(--arkitect-border-strong)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--arkitect-ring-offset)]",
  {
    variants: {
      variant: {
        default:
          "shadow-[var(--arkitect-shadow-surface)] hover:bg-[var(--arkitect-surface-hover)]",
        quiet:
          "bg-[var(--arkitect-field-muted)] text-[color:var(--arkitect-text-strong)] shadow-[var(--arkitect-shadow-soft)] hover:bg-[var(--arkitect-surface-hover)]",
        inset:
          "border border-[color:var(--arkitect-border)] bg-[var(--arkitect-field-inset)] shadow-[var(--arkitect-shadow-inset)] hover:bg-[var(--arkitect-panel)]",
        ghost:
          "bg-transparent shadow-none hover:bg-transparent",
        underline:
          "rounded-none border-b border-[color:var(--arkitect-border-strong)] bg-transparent px-0 shadow-none",
        error:
          "border border-[color:var(--arkitect-control-accent)]/42 bg-[var(--arkitect-error-bg)] shadow-[var(--arkitect-shadow-invalid)] focus-visible:ring-[color:var(--arkitect-border-strong)]",
      },
      inputSize: {
        sm: "h-9 px-3 text-xs",
        md: "h-[45px] px-4 text-sm",
        lg: "h-12 px-4 text-[15px]",
      },
    },
    defaultVariants: {
      variant: "default",
      inputSize: "md",
    },
  },
);

export interface ArkitectInputProps
  extends Omit<HTMLMotionProps<"input">, "ref" | "size">,
    VariantProps<typeof bjorkInputVariants> {
  icon?: React.ReactNode;
}

export function ArkitectInput({
  className,
  icon,
  variant,
  inputSize,
  type = "text",
  ...props
}: ArkitectInputProps) {
  const shouldReduceMotion = useReducedMotion();

  const input = (
    <motion.input
      data-slot="arkitect-input"
      data-variant={variant ?? "default"}
      data-size={inputSize ?? "md"}
      type={type}
      className={cn(
        bjorkInputVariants({
          variant,
          inputSize,
          className: cn(icon && "pl-9", className),
        })
      )}
      whileFocus={shouldReduceMotion ? undefined : { y: -1 }}
      transition={{ type: "spring", stiffness: 360, damping: 30 }}
      {...props}
    />
  );

  if (!icon) return input;

  return (
    <div data-slot="arkitect-input-wrap" className="relative w-full min-w-0">
      <span className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-[color:var(--arkitect-text-soft)] [&>svg]:size-4">
        {icon}
      </span>
      {input}
    </div>
  );
}

export { bjorkInputVariants };
