import { useTheme } from "next-themes";
import { Toaster as Sonner, toast } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      position="top-right"
      expand={false}
      richColors={false}
      duration={3500}
      gap={8}
      closeButton
      visibleToasts={3}
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-card/98 group-[.toaster]:backdrop-blur-xl group-[.toaster]:text-foreground group-[.toaster]:border group-[.toaster]:border-border/40 group-[.toaster]:shadow-lg group-[.toaster]:shadow-black/10 group-[.toaster]:text-sm group-[.toaster]:py-3 group-[.toaster]:px-4 group-[.toaster]:rounded-xl group-[.toaster]:max-w-[320px]",
          title: "group-[.toast]:font-semibold group-[.toast]:text-foreground",
          description: "group-[.toast]:text-muted-foreground group-[.toast]:text-xs group-[.toast]:mt-0.5",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground group-[.toast]:text-xs group-[.toast]:font-medium group-[.toast]:rounded-lg",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground group-[.toast]:text-xs group-[.toast]:rounded-lg",
          closeButton: "group-[.toast]:bg-card group-[.toast]:border-border/40 group-[.toast]:text-muted-foreground group-[.toast]:hover:text-foreground group-[.toast]:hover:bg-muted",
          success: "group-[.toaster]:border-success/40 group-[.toaster]:bg-card/98 group-[.toaster]:[&>svg]:text-success",
          error: "group-[.toaster]:border-destructive/40 group-[.toaster]:bg-card/98 group-[.toaster]:[&>svg]:text-destructive",
          warning: "group-[.toaster]:border-warning/40 group-[.toaster]:bg-card/98 group-[.toaster]:[&>svg]:text-warning",
          info: "group-[.toaster]:border-primary/40 group-[.toaster]:bg-card/98 group-[.toaster]:[&>svg]:text-primary",
          icon: "group-[.toast]:text-primary",
        },
      }}
      {...props}
    />
  );
};

export { Toaster, toast };
