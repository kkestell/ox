//! Publication, service order, termination and final drain of one child.

use std::time::Duration;

use crate::{ChildExit, ExitRecord};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Limits {
    pub(super) size: u64,
    pub(super) kill_delay: Duration,
    pub(super) output_grace: Duration,
}

#[derive(Clone, Copy)]
pub(super) enum Started {
    Spawned(u32),
    ChildReady,
    Renamed,
    Detached,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Start {
    SetUpChild(u32),
    Rename,
    Detach,
    Serve,
}

pub(super) fn advance(event: Started) -> Start {
    match event {
        Started::Spawned(pid) => Start::SetUpChild(pid),
        Started::ChildReady => Start::Rename,
        Started::Renamed => Start::Detach,
        Started::Detached => Start::Serve,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Pipe {
    Stdout,
    Stderr,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Work {
    Wake,
    Read(Pipe),
    Control,
    Input,
    EndTurn,
}

pub(super) fn turn(wake: bool, stdout: bool, stderr: bool) -> impl Iterator<Item = Work> {
    [
        wake.then_some(Work::Wake),
        stdout.then_some(Work::Read(Pipe::Stdout)),
        stderr.then_some(Work::Read(Pipe::Stderr)),
        Some(Work::Control),
        Some(Work::Input),
        Some(Work::EndTurn),
    ]
    .into_iter()
    .flatten()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Timer {
    Kill,
    Grace,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Check {
    Wake,
    Input,
}

#[derive(Clone, Copy)]
pub(super) enum Event {
    Wake,
    Checked(Check, Option<ChildExit>),
    Stop,
    InputFailed,
    Eof(Pipe),
    EndTurn { expired: Option<Timer>, end: u64 },
    Saved,
    Published,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Action {
    TryWait(Check),
    Term,
    Kill,
    Arm(Timer, Duration),
    Cancel(Timer),
    CloseInput,
    Close(Pipe),
    SaveStderr,
    Publish(ExitRecord),
    Finish,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Cleanup {
    KillAndWait,
    ReleaseLock,
    CloseControl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cause {
    Stop,
    Input,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Running,
    Term(Cause),
    Killed(Cause),
    Draining { exit: ChildExit, input_failed: bool },
    Saving(ExitRecord),
    Publishing,
    Done,
}

pub(super) struct Life {
    phase: Phase,
    stdout_open: bool,
    stderr_open: bool,
    kill_delay: Duration,
    output_grace: Duration,
}

impl Life {
    pub(super) fn new(limits: Limits) -> Self {
        Self {
            phase: Phase::Running,
            stdout_open: true,
            stderr_open: true,
            kill_delay: limits.kill_delay,
            output_grace: limits.output_grace,
        }
    }

    fn unreaped(&self) -> bool {
        matches!(
            self.phase,
            Phase::Running | Phase::Term(_) | Phase::Killed(_)
        )
    }

    pub(super) fn step(&mut self, event: Event) -> Vec<Action> {
        use Action::{
            Arm, Cancel, Close, CloseInput, Finish, Kill, Publish, SaveStderr, Term, TryWait,
        };
        let mut actions = Vec::new();
        match event {
            Event::Wake if self.unreaped() => actions.push(TryWait(Check::Wake)),
            // The pipe may break before SIGCHLD wakes us for an ordinary exit.
            Event::InputFailed if self.unreaped() => {
                actions.extend([CloseInput, TryWait(Check::Input)]);
            }
            Event::Stop | Event::Checked(Check::Input, None) if self.phase == Phase::Running => {
                self.phase = Phase::Term(if matches!(event, Event::Stop) {
                    Cause::Stop
                } else {
                    Cause::Input
                });
                actions.extend([Term, Arm(Timer::Kill, self.kill_delay)]);
            }
            Event::Checked(check, Some(exit)) if self.unreaped() => {
                if matches!(self.phase, Phase::Term(_)) {
                    actions.push(Cancel(Timer::Kill));
                }
                if check != Check::Input {
                    actions.push(CloseInput);
                }
                if self.stdout_open || self.stderr_open {
                    actions.push(Arm(Timer::Grace, self.output_grace));
                }
                self.phase = Phase::Draining {
                    exit,
                    input_failed: matches!(
                        self.phase,
                        Phase::Term(Cause::Input) | Phase::Killed(Cause::Input)
                    ),
                };
            }
            Event::Eof(pipe) => {
                match pipe {
                    Pipe::Stdout => self.stdout_open = false,
                    Pipe::Stderr => self.stderr_open = false,
                }
                actions.push(Close(pipe));
                if matches!(self.phase, Phase::Draining { .. })
                    && !self.stdout_open
                    && !self.stderr_open
                {
                    actions.push(Cancel(Timer::Grace));
                }
            }
            Event::EndTurn { expired, end } => match self.phase {
                Phase::Term(cause) if expired == Some(Timer::Kill) => {
                    self.phase = Phase::Killed(cause);
                    actions.extend([Kill, CloseInput]);
                }
                Phase::Draining { exit, input_failed }
                    if expired == Some(Timer::Grace)
                        || (!self.stdout_open && !self.stderr_open) =>
                {
                    self.phase = Phase::Saving(ExitRecord {
                        exit,
                        end,
                        input_failed,
                    });
                    actions.push(SaveStderr);
                }
                _ => (),
            },
            Event::Saved => {
                let Phase::Saving(record) = self.phase else {
                    unreachable!("stderr saved before recording exit")
                };
                self.phase = Phase::Publishing;
                actions.push(Publish(record));
            }
            Event::Published if self.phase == Phase::Publishing => {
                self.phase = Phase::Done;
                actions.push(Finish);
            }
            _ => (),
        }
        actions
    }

    pub(super) fn cleanup(&self) -> impl Iterator<Item = Cleanup> + use<> {
        [
            self.unreaped().then_some(Cleanup::KillAndWait),
            Some(Cleanup::ReleaseLock),
            Some(Cleanup::CloseControl),
        ]
        .into_iter()
        .flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ChildExit::{Code, Signal};
    use crate::serve::traffic::Output;
    use Action::*;
    use Cleanup::*;
    use Event::{Checked, EndTurn, Eof, InputFailed, Published, Saved, Stop, Wake};
    use Pipe::{Stderr, Stdout};

    const LIMITS: Limits = Limits {
        size: 16,
        kill_delay: Duration::from_millis(31),
        output_grace: Duration::from_millis(47),
    };
    const KILL: Action = Arm(Timer::Kill, LIMITS.kill_delay);
    const GRACE: Action = Arm(Timer::Grace, LIMITS.output_grace);

    fn reap(life: &mut Life, exit: ChildExit) -> Vec<Action> {
        assert_eq!(life.step(Wake), [TryWait(Check::Wake)]);
        life.step(Checked(Check::Wake, Some(exit)))
    }

    fn finish(life: &mut Life, expired: Option<Timer>, record: ExitRecord) {
        let turn = EndTurn {
            expired,
            end: record.end,
        };
        assert_eq!(life.step(turn), [SaveStderr]);
        assert_eq!(life.phase, Phase::Saving(record));
        assert_eq!(life.step(Saved), [Publish(record)]);
        assert_eq!(life.phase, Phase::Publishing);
        assert_eq!(life.step(Published), [Finish]);
        assert_eq!(life.phase, Phase::Done);
        assert!(life.cleanup().eq([ReleaseLock, CloseControl]));
        assert_eq!(life.step(turn), []);
    }

    #[test]
    fn publication_requires_a_configured_child() {
        assert_eq!(advance(Started::Spawned(42)), Start::SetUpChild(42));
        assert_eq!(advance(Started::ChildReady), Start::Rename);
        assert_eq!(advance(Started::Renamed), Start::Detach);
        assert_eq!(advance(Started::Detached), Start::Serve);
        assert!(
            Life::new(LIMITS)
                .cleanup()
                .eq([KillAndWait, ReleaseLock, CloseControl])
        );
    }

    #[test]
    fn stop_has_one_deadline() {
        assert!(turn(true, true, true).eq([
            Work::Wake,
            Work::Read(Stdout),
            Work::Read(Stderr),
            Work::Control,
            Work::Input,
            Work::EndTurn
        ]));
        assert!(turn(false, false, false).eq([Work::Control, Work::Input, Work::EndTurn]));
        let mut life = Life::new(LIMITS);
        assert_eq!(life.step(Stop), [Term, KILL]);
        assert_eq!(life.phase, Phase::Term(Cause::Stop));
        assert_eq!(life.step(Stop), []);
        assert_eq!(
            life.step(EndTurn {
                expired: None,
                end: 0
            }),
            []
        );
        assert_eq!(life.step(Wake), [TryWait(Check::Wake)]);
        assert_eq!(life.step(Checked(Check::Wake, None)), []);
        let expiry = EndTurn {
            expired: Some(Timer::Kill),
            end: 0,
        };
        assert_eq!(life.step(expiry), [Kill, CloseInput]);
        assert_eq!(life.phase, Phase::Killed(Cause::Stop));
        assert_eq!(life.step(Stop), []);
        assert_eq!(life.step(expiry), []);
        assert!(life.cleanup().eq([KillAndWait, ReleaseLock, CloseControl]));
        assert_eq!(reap(&mut life, Signal(9)), [CloseInput, GRACE]);
        finish(
            &mut life,
            Some(Timer::Grace),
            ExitRecord {
                exit: Signal(9),
                end: 0,
                input_failed: false,
            },
        );

        let mut life = Life::new(LIMITS);
        assert_eq!(life.step(Stop), [Term, KILL]);
        assert_eq!(
            reap(&mut life, Signal(15)),
            [Cancel(Timer::Kill), CloseInput, GRACE]
        );
        assert_eq!(life.step(Stop), []);
        assert_eq!(life.step(expiry), []);
    }

    #[test]
    fn failure_checks_exit_before_stopping() {
        let mut life = Life::new(LIMITS);
        assert_eq!(life.step(InputFailed), [CloseInput, TryWait(Check::Input)]);
        assert_eq!(life.step(Checked(Check::Input, Some(Code(7)))), [GRACE]);
        assert_eq!(life.step(Wake), []);
        assert_eq!(life.step(InputFailed), []);
        finish(
            &mut life,
            Some(Timer::Grace),
            ExitRecord {
                exit: Code(7),
                end: 6,
                input_failed: false,
            },
        );

        let mut life = Life::new(LIMITS);
        assert_eq!(life.step(Stop), [Term, KILL]);
        assert_eq!(life.step(InputFailed), [CloseInput, TryWait(Check::Input)]);
        assert_eq!(life.step(Checked(Check::Input, None)), []);
        assert_eq!(
            reap(&mut life, Signal(15)),
            [Cancel(Timer::Kill), CloseInput, GRACE]
        );
        finish(
            &mut life,
            Some(Timer::Grace),
            ExitRecord {
                exit: Signal(15),
                end: 6,
                input_failed: false,
            },
        );

        let mut life = Life::new(LIMITS);
        assert_eq!(life.step(InputFailed), [CloseInput, TryWait(Check::Input)]);
        assert_eq!(life.step(Checked(Check::Input, None)), [Term, KILL]);
        assert_eq!(life.step(Stop), []);
        assert_eq!(
            reap(&mut life, Signal(15)),
            [Cancel(Timer::Kill), CloseInput, GRACE]
        );
        let record = ExitRecord {
            exit: Signal(15),
            end: 6,
            input_failed: true,
        };
        finish(&mut life, Some(Timer::Grace), record);
        assert_eq!(record.to_string(), "signal 15\nend 6\ninput failed\n");
        assert_eq!(record.to_string().parse::<ExitRecord>().unwrap(), record);

        let mut life = Life::new(LIMITS);
        assert_eq!(life.step(InputFailed), [CloseInput, TryWait(Check::Input)]);
        assert_eq!(life.step(Checked(Check::Input, None)), [Term, KILL]);
        assert_eq!(
            life.step(EndTurn {
                expired: Some(Timer::Kill),
                end: 6
            }),
            [Kill, CloseInput]
        );
        assert_eq!(reap(&mut life, Signal(9)), [CloseInput, GRACE]);
        finish(
            &mut life,
            Some(Timer::Grace),
            ExitRecord {
                exit: Signal(9),
                ..record
            },
        );
    }

    #[test]
    fn drain_owns_the_last_offset() {
        let mut life = Life::new(LIMITS);
        assert_eq!(life.step(Eof(Stdout)), [Close(Stdout)]);
        assert_eq!(life.step(Eof(Stderr)), [Close(Stderr)]);
        assert_eq!(
            life.step(EndTurn {
                expired: None,
                end: 0
            }),
            []
        );
        assert_eq!(reap(&mut life, Code(7)), [CloseInput]);
        let empty = ExitRecord {
            exit: Code(7),
            end: 0,
            input_failed: false,
        };
        finish(&mut life, None, empty);

        let mut life = Life::new(LIMITS);
        let mut output = Output::new(LIMITS.size);
        output.appended(output.append(b"last\n").unwrap().bytes.len());
        assert_eq!(reap(&mut life, Code(7)), [CloseInput, GRACE]);
        assert_eq!(
            life.step(EndTurn {
                expired: None,
                end: output.end
            }),
            []
        );
        assert_eq!(life.step(Eof(Stderr)), [Close(Stderr)]);
        output.appended(output.append(b"late\n").unwrap().bytes.len());
        assert_eq!(
            life.step(Eof(Stdout)),
            [Close(Stdout), Cancel(Timer::Grace)]
        );
        assert_eq!(output.end, 10);
        assert_eq!(output.tail, b"");
        finish(
            &mut life,
            None,
            ExitRecord {
                end: output.end,
                ..empty
            },
        );

        let mut life = Life::new(LIMITS);
        let mut output = Output::new(LIMITS.size);
        assert_eq!(life.step(Eof(Stdout)), [Close(Stdout)]);
        assert_eq!(reap(&mut life, Code(7)), [CloseInput, GRACE]);
        output.stderr(b"late");
        assert_eq!(
            life.step(EndTurn {
                expired: None,
                end: output.end
            }),
            []
        );
        assert_eq!(
            life.step(Eof(Stderr)),
            [Close(Stderr), Cancel(Timer::Grace)]
        );
        assert_eq!(output.tail, b"late");
        finish(&mut life, None, empty);
    }

    #[test]
    fn grace_ends_an_incomplete_drain() {
        for closed in [Stderr, Stdout] {
            let mut life = Life::new(LIMITS);
            assert_eq!(life.step(Eof(closed)), [Close(closed)]);
            assert_eq!(reap(&mut life, Code(7)), [CloseInput, GRACE]);
            assert_eq!(
                life.step(EndTurn {
                    expired: None,
                    end: 6
                }),
                []
            );
            finish(
                &mut life,
                Some(Timer::Grace),
                ExitRecord {
                    exit: Code(7),
                    end: 6,
                    input_failed: false,
                },
            );
        }
        let mut life = Life::new(Limits {
            output_grace: Duration::ZERO,
            ..LIMITS
        });
        assert_eq!(
            reap(&mut life, Code(7)),
            [CloseInput, Arm(Timer::Grace, Duration::ZERO)]
        );
        let mut output = Output::new(LIMITS.size);
        output.appended(output.append(b"late").unwrap().bytes.len());
        finish(
            &mut life,
            Some(Timer::Grace),
            ExitRecord {
                exit: Code(7),
                end: output.end,
                input_failed: false,
            },
        );
    }

    #[test]
    fn failed_recording_never_invents_an_exit() {
        let mut life = Life::new(LIMITS);
        let output = Output::new(LIMITS.size);
        assert_eq!(output.append(b"failed").unwrap().bytes, b"failed");
        assert_eq!(output.end, 0);
        assert!(life.cleanup().eq([KillAndWait, ReleaseLock, CloseControl]));
        assert_eq!(reap(&mut life, Code(7)), [CloseInput, GRACE]);
        assert!(life.cleanup().eq([ReleaseLock, CloseControl]));
        assert_eq!(
            life.step(EndTurn {
                expired: Some(Timer::Grace),
                end: 0
            }),
            [SaveStderr]
        );
        assert!(life.cleanup().eq([ReleaseLock, CloseControl]));
        assert_eq!(
            life.step(Saved),
            [Publish(ExitRecord {
                exit: Code(7),
                end: 0,
                input_failed: false
            })]
        );
        assert!(life.cleanup().eq([ReleaseLock, CloseControl]));
    }
}
