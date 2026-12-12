import 'server-only';
import {
	batchResponseSchema,
	validResponseSchema,
	loginSchema,
	accessDeniedSchema
} from '@/types/ubusCalls';
import { db } from './dbDriver';
import { routersTable } from '@/drizzle/schema/schema';
import { eq } from 'drizzle-orm';
import { logError } from '../client/errorLog';

type UbusCallReturnType =
	| {
			success: true;
			data: {
				jsonrpc: string;
				id: number;
				result: [number, any?];
			};
			call: object;
			rawResponse: object;
	  }
	| {
			success: false;
			ubusErrorMessage: string;
			call: object;
			rawResponse?: object;
			error?: unknown;
			loginRawResponse?: object;
			loginCall?: object;
	  };

export async function ubusCall({
	displayName,
	params,
	attemptRetry = true
}: {
	displayName: string;
	params: [string, string, { [key: string]: any }];
	attemptRetry?: boolean;
}): Promise<UbusCallReturnType> {
	try {
		const session = await getSession(displayName);
		if (!session.success) {
			return {
				...session,
				call: params
			};
		}
		const ubusObject = {
			jsonrpc: '2.0',
			id: 1,
			method: 'call',
			params: [session.data.sessionKey, ...params]
		};

		let callResponse = await sendUbus(session.data.routerIP, ubusObject);
		if (!callResponse.success && attemptRetry) {
			const newLogin = await dedupedLogin({
				routerIP: session.data.routerIP,
				username: session.data.username,
				password: session.data.password
			});

			if (!newLogin.success) {
				return {
					...newLogin,
					call: params
				};
			}
			const newUbusObject = {
				jsonrpc: '2.0',
				id: 1,
				method: 'call',
				params: [newLogin.data.ubus_rpc_session, ...params]
			};
			callResponse = await sendUbus(session.data.routerIP, newUbusObject);
			if (!callResponse.success) {
				return callResponse;
			}
		}
		if (!callResponse.success) {
			return callResponse;
		}
		await updateLastAccessed(displayName);
		return callResponse;
	} catch (error) {
		return {
			success: false,
			ubusErrorMessage: 'Something went wrong while executing the command.',
			call: params,
			error
		};
	}
}

type UbusBatchCallReturnType = Promise<
	| {
			success: true;
			data: UbusBatchResponses[];
	  }
	| {
			success: false;
			ubusErrorMessage: string;
			calls: object;
			rawResponse?: object;
			error?: unknown;
			loginRawResponse?: object;
			loginCall?: object;
	  }
>;

export async function ubusBatchCall({
	displayName,
	calls,
	attemptRetry = true
}: {
	displayName: string;
	calls: {
		id: number | string;
		params: [string, string, { [key: string]: any }];
	}[];
	attemptRetry?: boolean;
}): UbusBatchCallReturnType {
	try {
		const session = await getSession(displayName);
		if (!session.success) {
			return {
				...session,
				calls
			} as const;
		}
		const ubusObjects = calls.map((call) => ({
			jsonrpc: '2.0',
			id: call.id,
			method: 'call',
			params: [session.data.sessionKey, ...call.params]
		}));

		let batchResponse = await sendUbusBatch(session.data.routerIP, ubusObjects);
		if (!batchResponse.success && attemptRetry) {
			const newLogin = await dedupedLogin({
				routerIP: session.data.routerIP,
				username: session.data.username,
				password: session.data.password
			});
			if (!newLogin.success) {
				return {
					...newLogin,
					calls
				} as const;
			}

			const retriedUbusObjects = calls.map((call) => ({
				jsonrpc: '2.0',
				id: call.id,
				method: 'call',
				params: [newLogin.data.ubus_rpc_session, ...call.params]
			}));

			batchResponse = await sendUbusBatch(
				session.data.routerIP,
				retriedUbusObjects
			);
			if (!batchResponse.success) {
				return {
					...batchResponse
				} as const;
			}
		}
		if (!batchResponse.success) {
			return {
				...batchResponse
			} as const;
		}
		if (
			batchResponse.hasAccessDenied &&
			batchResponse.hasAccessDenied.every((hasAccessDenied) => hasAccessDenied)
		) {
			dedupedLogin({
				// TODO: We should retry all the ubus calls here
				// Because if we are getting access denied, it means
				// all the calls failed due to expired session
				routerIP: session.data.routerIP,
				username: session.data.username,
				password: session.data.password
			});
		}
		await updateLastAccessed(displayName);
		return { success: true, data: batchResponse.data } as const;
	} catch (error) {
		return {
			success: false,
			ubusErrorMessage: 'Something went wrong while executing the command.',
			calls,
			error
		} as const;
	}
}

const loginPromises = new Map<string, LoginReturnType>();
async function dedupedLogin({
	routerIP,
	username,
	password
}: {
	routerIP: string;
	username: string;
	password: string;
}) {
	if (loginPromises.has(routerIP)) {
		return loginPromises.get(routerIP)!;
	}
	const promise = login({ routerIP, username, password }).finally(() => {
		loginPromises.delete(routerIP);
	});

	loginPromises.set(routerIP, promise);
	return promise;
}

type LoginReturnType = Promise<
	| {
			success: true;
			data: {
				ubus_rpc_session: string;
				timeout: number;
				expires: number;
			};
	  }
	| {
			success: false;
			ubusErrorMessage: string;
			error?: unknown;
			loginRawResponse?: object;
			loginCall?: object;
	  }
>;
export async function login({
	routerIP,
	username,
	password,
	isNew
}: {
	routerIP: string;
	username: string;
	password: string;
	isNew?: boolean;
}): LoginReturnType {
	const ubusObject = {
		jsonrpc: '2.0',
		id: 1,
		method: 'call',
		params: [
			'00000000000000000000000000000000',
			'session',
			'login',
			{
				username,
				password,
				timeout: 3600
			}
		]
	};

	try {
		const response = await fetch(routerIP + '/ubus', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify(ubusObject)
		});

		const ubusResponse = await response.json();
		const parsedUbusResponse = loginSchema.safeParse(ubusResponse);
		if (!parsedUbusResponse.success) {
			return {
				success: false,
				error: parsedUbusResponse.error,
				ubusErrorMessage: 'Failed to parse ubus login response',
				loginRawResponse: ubusResponse,
				loginCall: ubusObject
			};
		}

		if (parsedUbusResponse.data.result[0] === 6) {
			return {
				success: false,
				ubusErrorMessage: 'Login failed due to bad credentials',
				loginRawResponse: ubusResponse,
				loginCall: ubusObject
			};
		}

		if (!isNew) {
			await db
				.update(routersTable)
				.set({
					lastAccessed: Date.now(),
					session: parsedUbusResponse.data.result[1].ubus_rpc_session
				})
				.where(eq(routersTable.routerIP, routerIP));
		}

		return {
			success: true,
			data: parsedUbusResponse.data.result[1]
		};
	} catch (error) {
		return {
			success: false,
			error,
			ubusErrorMessage:
				'Fetch request failed during login. Please check your router IP and make sure it is reachable'
		};
	}
}

async function updateLastAccessed(displayName: string) {
	try {
		await db
			.update(routersTable)
			.set({ lastAccessed: Date.now() })
			.where(eq(routersTable.displayName, displayName));
	} catch (error) {
		logError({
			displayName,
			errorMessage:
				'Failed to update lastAccessed in DB after a successful ubus call',
			error
		});
	}
}

async function getSession(displayName: string) {
	try {
		const [session] = await db
			.select({
				routerIP: routersTable.routerIP,
				sessionKey: routersTable.session,
				username: routersTable.username,
				password: routersTable.password,
				lastAccessed: routersTable.lastAccessed
			})
			.from(routersTable)
			.where(eq(routersTable.displayName, displayName))
			.limit(1);

		let sessionKey = session.sessionKey;

		if (loginPromises.has(displayName)) {
			const response = await loginPromises.get(displayName)!;
			if (response.success) sessionKey = response.data.ubus_rpc_session;
		} else if (session.lastAccessed + 3_500_000 < Date.now()) {
			const newLogin = await dedupedLogin({
				routerIP: session.routerIP,
				username: session.username,
				password: session.password
			});
			if (!newLogin.success) {
				return {
					...newLogin
				} as const;
			}
			sessionKey = newLogin.data.ubus_rpc_session;
		}

		return {
			success: true,
			data: { ...session, sessionKey }
		} as const;
	} catch (error) {
		return {
			success: false,
			ubusErrorMessage: 'Something went wrong while fetching the session.',
			error
		} as const;
	}
}

// From libubus: enum ubus_msg_status
const UBUS_STATUS_NAMES: Record<number, string> = {
	1: 'INVALID_COMMAND',
	2: 'INVALID_ARGUMENT',
	3: 'METHOD_NOT_FOUND',
	4: 'NOT_FOUND',
	5: 'NO_DATA',
	6: 'PERMISSION_DENIED',
	7: 'TIMEOUT',
	8: 'NOT_SUPPORTED',
	9: 'UNKNOWN_ERROR',
	10: 'CONNECTION_FAILED',
	11: 'NO_MEMORY',
	12: 'PARSE_ERROR',
	13: 'SYSTEM_ERROR'
};

type SendUbusReturnType = Promise<
	| {
			success: true;
			data: {
				jsonrpc: string;
				id: number;
				result: [number, any?];
			};
			rawResponse: object;
			call: object;
	  }
	| {
			success: false;
			ubusErrorMessage: string;
			call: object;
			error?: unknown;
			rawResponse?: object;
	  }
>;
async function sendUbus(
	routerIP: string,
	ubusObject: object,
	timeout = 2000
): SendUbusReturnType {
	try {
		const response = await fetch(routerIP + '/ubus', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(ubusObject)
			// signal: AbortSignal.timeout(timeout)
		});
		const jsonResponse = await response.json();
		const parsedResponse = validResponseSchema.safeParse(jsonResponse);
		if (!parsedResponse.success) {
			const accessDeniedCheck = accessDeniedSchema.safeParse(jsonResponse);
			if (accessDeniedCheck.success) {
				return {
					success: false,
					ubusErrorMessage: 'Access denied',
					rawResponse: jsonResponse,
					call: ubusObject
				};
			}
			return {
				success: false,
				ubusErrorMessage: 'Failed to parse ubus response',
				error: parsedResponse.error,
				rawResponse: jsonResponse,
				call: ubusObject
			};
		}
		const status = parsedResponse.data.result[0];
		if (status !== 0) {
			return {
				success: false,
				ubusErrorMessage: `ubus call failed with status ${status} (${UBUS_STATUS_NAMES[status] ?? 'UNKNOWN'})`,
				rawResponse: jsonResponse,
				call: ubusObject
			};
		}
		return {
			success: true,
			data: parsedResponse.data,
			rawResponse: jsonResponse,
			call: ubusObject
		};
	} catch (error) {
		return {
			success: false,
			error,
			ubusErrorMessage:
				'Fetch request failed during call. Please check your router IP and make sure it is reachable',
			call: ubusObject
		};
	}
}

type UbusBatchResponses =
	| {
			success: true;
			jsonrpc: string;
			id: number;
			result: [number, any?];
			rawResponse: object;
			call: object;
	  }
	| {
			success: false;
			jsonrpc: string;
			id: number;
			ubusErrorMessage: string;
			// ubus status code when the call returned one (non-zero); undefined for JSON-RPC errors
			ubusStatus?: number;
			rawResponse: object;
			call: object;
	  };

type SendUbusBatchReturnType = Promise<
	| {
			success: true;
			data: UbusBatchResponses[];
			hasAccessDenied: boolean[];
	  }
	| {
			success: false;
			ubusErrorMessage: string;
			calls: object[];
			rawResponse?: object;
			error?: unknown;
			loginRawResponse?: object;
			loginCall?: object;
	  }
>;
async function sendUbusBatch(
	routerIP: string,
	calls: object[],
	timeout = 2000
): SendUbusBatchReturnType {
	try {
		const response = await fetch(routerIP + '/ubus', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(calls)
			// signal: AbortSignal.timeout(timeout)
		});
		const jsonResponse = await response.json();
		const parsedResponse = batchResponseSchema.safeParse(jsonResponse);
		if (!parsedResponse.success) {
			return {
				success: false,
				error: parsedResponse.error,
				ubusErrorMessage: 'Failed to parse ubus batch response',
				rawResponse: jsonResponse,
				calls: calls
			};
		}
		let hasAccessDenied: boolean[] = [];
		const filteredPrasedResponses = parsedResponse.data.map(
			(filteredParsedResponse) => {
				const status = filteredParsedResponse.result?.[0];
				if (filteredParsedResponse.result && status === 0) {
					hasAccessDenied.push(false);
					return {
						success: true,
						jsonrpc: filteredParsedResponse.jsonrpc,
						id: filteredParsedResponse.id,
						result: filteredParsedResponse.result,
						rawResponse: jsonResponse.find(
							(response: any) => response.id === filteredParsedResponse.id
						),
						call: calls.find(
							(call: any) => call.id === filteredParsedResponse.id
						) as object
					} as const;
				} else {
					const checkAccessDenied = accessDeniedSchema.safeParse(
						filteredParsedResponse
					);
					if (checkAccessDenied.success) {
						hasAccessDenied.push(true);
					}
					return {
						success: false,
						jsonrpc: filteredParsedResponse.jsonrpc,
						id: filteredParsedResponse.id,
						ubusStatus: status,
						ubusErrorMessage: checkAccessDenied.success
							? 'Access denied'
							: status !== undefined
								? `ubus call failed with status ${status} (${UBUS_STATUS_NAMES[status] ?? 'UNKNOWN'})`
								: 'Failed to parse ubus response',
						rawResponse: jsonResponse.find(
							(response: any) => response.id === filteredParsedResponse.id
						),
						call: calls.find(
							(call: any) => call.id === filteredParsedResponse.id
						) as object
					} as const;
				}
			}
		);
		return {
			success: true,
			data: filteredPrasedResponses,
			hasAccessDenied
		};
	} catch (error) {
		return {
			success: false,
			error,
			ubusErrorMessage:
				'Fetch request failed during batch call. Please check your router IP and make sure it is reachable',
			calls
		};
	}
}
