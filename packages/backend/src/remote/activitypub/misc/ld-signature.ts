import * as crypto from 'node:crypto';
import jsonld from 'jsonld';
import { CONTEXTS, WellKnownContext } from './contexts.js';
import fetch from 'node-fetch';
import { httpAgent, httpsAgent } from '@/misc/fetch.js';
import { IdentifiableError } from '@/misc/identifiable-error.js';

// RsaSignature2017 based from https://github.com/transmute-industries/RsaSignature2017

const LD_SIGNATURE_CANONICALIZATION_TIMEOUT_MS = 5000;

export class JsonLdError extends IdentifiableError {
	constructor(id: string, message?: string) {
		super(id, message);
	}
}

class JsonLdCanonicalizationTimeoutError extends JsonLdError {
	constructor() {
		super('8562cce7-8f40-4d38-9198-617015073251', 'LD signature canonicalization timed out');
	}
}

export class LdSignature {
	public debug = false;
	public preLoad = true;
	public loaderTimeout = 10 * 1000;

	constructor() {
	}

	public async signRsaSignature2017(data: any, privateKey: string, creator: string, domain?: string, created?: Date): Promise<any> {
		const options = {
			type: 'RsaSignature2017',
			creator,
			domain,
			nonce: crypto.randomBytes(16).toString('hex'),
			created: (created || new Date()).toISOString(),
		} as {
			type: string;
			creator: string;
			domain?: string;
			nonce: string;
			created: string;
		};

		if (!domain) {
			delete options.domain;
		}

		const toBeSigned = await this.createVerifyData(data, options);

		const signer = crypto.createSign('sha256');
		signer.update(toBeSigned);
		signer.end();

		const signature = signer.sign(privateKey);

		return {
			...data,
			signature: {
				...options,
				signatureValue: signature.toString('base64'),
			},
		};
	}

	public async verifyRsaSignature2017(data: any, signature: any, publicKey: string): Promise<boolean> {
		const signal = AbortSignal.timeout(LD_SIGNATURE_CANONICALIZATION_TIMEOUT_MS);
		let toBeSigned: string;

		try {
			toBeSigned = await this.createVerifyData(data, signature, signal);
		} catch (error) {
			if (signal.aborted) {
				throw new LdSignatureCanonicalizationTimeoutError();
			}
			throw error;
		}

		const verifier = crypto.createVerify('sha256');
		verifier.update(toBeSigned);
		return verifier.verify(publicKey, signature.signatureValue, 'base64');
	}

	public async createVerifyData(data: any, options: any, signal?: AbortSignal): Promise<string> {
		const transformedOptions = {
			...options,
			'@context': 'https://w3id.org/identity/v1',
		};
		delete transformedOptions['type'];
		delete transformedOptions['id'];
		delete transformedOptions['signatureValue'];
		const canonizedOptions = await this.normalize(transformedOptions, signal);
		const optionsHash = this.sha256(canonizedOptions);
		const transformedData = { ...data };
		const cannonidedData = await this.normalize(transformedData, signal);
		if (this.debug) console.debug(`cannonidedData: ${cannonidedData}`);
		const documentHash = this.sha256(cannonidedData);
		const verifyData = `${optionsHash}${documentHash}`;
		return verifyData;
	}

	public async normalize(data: any, signal?: AbortSignal): Promise<string> {
		signal?.throwIfAborted();

		const customLoader = this.getLoader();
		const normalized = await jsonld.normalize(data, {
			documentLoader: customLoader,
			canonizeOptions: { signal },
		});

		signal?.throwIfAborted();

		return normalized;
	}

	public async compactToWellKnown(data: any): Promise<any> {
		const options = { documentLoader: this.getLoader() };
		const context = WellKnownContext as any;
		return await jsonld.compact(data, context, options);
	}

	private getLoader() {
		return async (url: string): Promise<any> => {
			if (!url.match('^https?\:\/\/')) throw `Invalid URL ${url}`;

			if (this.preLoad) {
				if (url in CONTEXTS) {
					if (this.debug) console.debug(`HIT: ${url}`);
					return {
						contextUrl: null,
						document: CONTEXTS[url],
						documentUrl: url,
					};
				}
			}

			if (this.debug) console.debug(`MISS: ${url}`);
			const document = await this.fetchDocument(url);
			return {
				contextUrl: null,
				document: document,
				documentUrl: url,
			};
		};
	}

	private async fetchDocument(url: string) {
		const json = await fetch(url, {
			headers: {
				Accept: 'application/ld+json, application/json',
			},
			size: 1024 * 1024, // 1MiB
			// TODO
			//timeout: this.loaderTimeout,
			agent: u => u.protocol === 'http:' ? httpAgent : httpsAgent,
		}).then(res => {
			if (!res.ok) {
				throw `${res.status} ${res.statusText}`;
			} else {
				return res.json();
			}
		});

		return json;
	}

	public sha256(data: string): string {
		const hash = crypto.createHash('sha256');
		hash.update(data);
		return hash.digest('hex');
	}

	public containsForbiddenDirectives(doc: any): boolean {
		if (typeof doc === "object" && doc !== null) {
			if (Array.isArray(doc)) {
				for (const item of doc) {
					if (this.containsForbiddenDirectives(item)) {
						return true;
					}
				}
			} else {
				for (const [key, value] of Object.entries(doc)) {
					if (["@included", "@graph", "@reverse"].includes(key)) {
						return true;
					}

					if (typeof value === "object" && value !== null) {
						if (this.containsForbiddenDirectives(value)) {
							return true;
						}
					}
				}
			}
		}
		return false;
	}
}
