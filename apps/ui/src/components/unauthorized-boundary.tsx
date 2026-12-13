import { Component, useEffect, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { errorText, QueryServerError, signOutIfRejected, watchQueryRecovery } from "@/lib/admin";

type Props = { children: ReactNode };
type State = { error: Error | null };

export class UnauthorizedBoundary extends Component<Props, State> {
  override state: State = { error: null };
  private cancelRecovery: (() => void) | undefined;

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error) {
    this.release();
    if (signOutIfRejected(error) || !(error instanceof QueryServerError)) return;
    this.cancelRecovery = watchQueryRecovery(error.watch, {
      onRecovered: (release) => {
        this.cancelRecovery = release;
        this.setState({ error: null });
      },
      onFailed: (failure) => {
        this.cancelRecovery = undefined;
        if (!signOutIfRejected(failure)) this.setState({ error: failure });
      },
    });
  }

  override componentWillUnmount() {
    this.release();
  }

  private release = () => {
    this.cancelRecovery?.();
    this.cancelRecovery = undefined;
  };

  private retry = () => {
    this.release();
    this.setState({ error: null });
  };

  override render() {
    if (this.state.error) {
      return (
        <div className="mx-auto max-w-(--breakpoint-xl) px-4 pt-5 md:px-8 md:pt-7">
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-card px-4 py-3 ring-1 ring-foreground/10">
            <span className="text-bordeaux" role="alert">{errorText(this.state.error)}</span>
            <Button variant="outline" className="ml-auto" onClick={this.retry}>Retry</Button>
          </div>
        </div>
      );
    }
    return <>{this.props.children}<ReleaseAfterMount release={this.release} /></>;
  }
}

function ReleaseAfterMount({ release }: { release: () => void }) {
  useEffect(release, [release]);
  return null;
}
