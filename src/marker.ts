/**
 * Marker protocol for the shared terminal.
 *
 * Pi injects a command wrapped in invisible OSC 9 markers so it can detect
 * command completion and capture a clean result, while everything stays
 * visible in the web terminal (xterm.js ignores unknown OSC sequences).
 *
 *   PISTART marker:  ESC ] 9 ; PISTART        BEL
 *   PIDONE  marker:  ESC ] 9 ; PIDONE:<exit>:<pwd>  BEL
 *
 * The shell line Pi writes is:
 *   printf '\x1b]9;PISTART\x07'; <cmd>; __pi_code=$?; printf '\x1b]9;PIDONE:%d:%s\x07' "$__pi_code" "$PWD"
 *
 * - The echoed command line and the remote prompt fall OUTSIDE the markers,
 *   so they never pollute Pi's captured result.
 * - "Clean" output = bytes between PISTART and PIDONE with all ANSI escape
 *   sequences (CSI/OSC) stripped, giving Pi readable command output.
 */

export type Marker =
	| { type: "start" }
	| { type: "done"; exit: number; pwd: string };

export class MarkerParser {
	/** Clean (ANSI-stripped) bytes captured between PISTART and PIDONE. */
	onClean: (chunk: Buffer) => void = () => {};
	/** Marker events. */
	onMarker: (m: Marker) => void = () => {};

	private state: "normal" | "esc" | "csi" | "osc" | "osc_st" = "normal";
	private oscBuf: number[] = [];
	private capturing = false;
	private pending: number[] = [];

	feed(chunk: Buffer): void {
		for (let i = 0; i < chunk.length; i++) {
			const b = chunk[i];
			switch (this.state) {
				case "normal":
					if (b === 0x1b) {
						this.flush();
						this.state = "esc";
					} else if (this.capturing) {
						this.pending.push(b);
					}
					break;
				case "esc":
					if (b === 0x5b) {
						// [  -> CSI
						this.state = "csi";
					} else if (b === 0x5d) {
						// ]  -> OSC
						this.oscBuf = [];
						this.state = "osc";
					} else if (b === 0x1b) {
						// ESC ESC -> stay
						this.state = "esc";
					} else {
						// Unknown single-char escape: keep as literal text for fidelity.
						if (this.capturing) {
							this.pending.push(0x1b, b);
						}
						this.state = "normal";
					}
					break;
				case "csi":
					// CSI terminates on a final byte 0x40..0x7e.
					if (b >= 0x40 && b <= 0x7e) this.state = "normal";
					break;
				case "osc":
					if (b === 0x07) {
						// BEL terminates OSC.
						this.handleOsc();
						this.state = "normal";
					} else if (b === 0x1b) {
						// ST = ESC \
						this.state = "osc_st";
					} else {
						this.oscBuf.push(b);
					}
					break;
				case "osc_st":
					if (b === 0x5c) this.handleOsc();
					this.state = "normal";
					break;
			}
		}
		this.flush();
	}

	private flush(): void {
		if (this.pending.length) {
			this.onClean(Buffer.from(this.pending));
			this.pending = [];
		}
	}

	private handleOsc(): void {
		const s = Buffer.from(this.oscBuf).toString("utf8");
		if (s === "9;PISTART") {
			this.capturing = true;
			this.flush();
			this.onMarker({ type: "start" });
		} else if (s.startsWith("9;PIDONE:")) {
			this.capturing = false;
			this.flush();
			const rest = s.slice("9;PIDONE:".length);
			const sep = rest.indexOf(":");
			let exit = -1;
			let pwd = "";
			if (sep >= 0) {
				exit = Number.parseInt(rest.slice(0, sep), 10);
				pwd = rest.slice(sep + 1);
			} else {
				exit = Number.parseInt(rest, 10);
			}
			if (Number.isNaN(exit)) exit = -1;
			this.onMarker({ type: "done", exit, pwd });
		}
		// Other OSC sequences are ignored (invisible to the terminal anyway).
	}
}

/** Build the shell injection that wraps a command with start/done markers. */
export function buildInjection(command: string): string {
	return `printf '\\x1b]9;PISTART\\x07'; ${command}; __pi_code=$?; printf '\\x1b]9;PIDONE:%d:%s\\x07' "$__pi_code" "$PWD"\n`;
}
