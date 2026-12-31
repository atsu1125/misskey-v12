import ms from 'ms';
import { Not } from 'typeorm';
import { Pages, DriveFiles } from '@/models/index.js';
import define from '../../define.js';
import { ApiError } from '../../error.js';
import { isDeepStrictEqual } from 'node:util';
import { MAX_PAGE_BLOCKS, MAX_PAGE_BLOCK_DEPTH } from '@/const.js';

type PageContentCheckResult = 'ok' | 'invalid' | 'tooManyBlocks';

function checkPageContent(content: unknown[]): PageContentCheckResult {
	let count = 0;

	const walk = (blocks: unknown[], depth: number): PageContentCheckResult => {
		if (depth > MAX_PAGE_BLOCK_DEPTH) return 'tooManyBlocks';

		for (const block of blocks) {
			count++;
			if (count > MAX_PAGE_BLOCKS) return 'tooManyBlocks';

			if (typeof block !== 'object' || block === null || Array.isArray(block)) {
				return 'invalid';
			}

			// 最深階層のsectionは見出しがh7になるため禁止
			if ('type' in block && block.type === 'section' && depth >= MAX_PAGE_BLOCK_DEPTH) {
				return 'tooManyBlocks';
			}

			if (!('children' in block) || block.children == null) continue;
			if (!Array.isArray(block.children)) return 'invalid';

			const result = walk(block.children, depth + 1);
			if (result !== 'ok') return result;
		}

		return 'ok';
	};

	return walk(content, 1);
}

export const meta = {
	tags: ['pages'],

	requireCredential: true,

	kind: 'write:pages',

	limit: {
		duration: ms('1hour'),
		max: 300,
	},

	errors: {
		noSuchPage: {
			message: 'No such page.',
			code: 'NO_SUCH_PAGE',
			id: '21149b9e-3616-4778-9592-c4ce89f5a864',
		},

		accessDenied: {
			message: 'Access denied.',
			code: 'ACCESS_DENIED',
			id: '3c15cd52-3b4b-4274-967d-6456fc4f792b',
		},

		noSuchFile: {
			message: 'No such file.',
			code: 'NO_SUCH_FILE',
			id: 'cfc23c7c-3887-490e-af30-0ed576703c82',
		},
		nameAlreadyExists: {
			message: 'Specified name already exists.',
			code: 'NAME_ALREADY_EXISTS',
			id: '2298a392-d4a1-44c5-9ebb-ac1aeaa5a9ab',
		},
		tooManyBlocks: {
			message: 'The page has too many blocks or they are nested too deeply.',
			code: 'TOO_MANY_BLOCKS',
			id: 'c39ec121-38e1-4eb2-be34-f706224df4df',
		},
		invalidContent: {
			message: 'The page content is invalid.',
			code: 'INVALID_CONTENT',
			id: 'bf44daaf-4105-438e-868c-7ad10d1ae6ac',
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		pageId: { type: 'string', format: 'misskey:id' },
		title: { type: 'string' },
		name: { type: 'string', minLength: 1 },
		summary: { type: 'string', nullable: true },
		content: { type: 'array', items: {
			type: 'object', additionalProperties: true,
		} },
		variables: { type: 'array', items: {
			type: 'object', additionalProperties: true,
		} },
		script: { type: 'string' },
		eyeCatchingImageId: { type: 'string', format: 'misskey:id', nullable: true },
		font: { type: 'string', enum: ['serif', 'sans-serif'] },
		alignCenter: { type: 'boolean' },
		hideTitleWhenPinned: { type: 'boolean' },
	},
	required: ['pageId', 'title', 'name', 'content', 'variables', 'script'],
} as const;

// eslint-disable-next-line import/no-default-export
export default define(meta, paramDef, async (ps, user) => {
	const page = await Pages.findOneBy({ id: ps.pageId });
	if (page == null) {
		throw new ApiError(meta.errors.noSuchPage);
	}
	if (page.userId !== user.id) {
		throw new ApiError(meta.errors.accessDenied);
	}

	// 本文が変更されている場合のみ検証する
	let content = ps.content;

	if (!isDeepStrictEqual(content, page.content)) {
		const contentCheck = checkPageContent(content);

		if (contentCheck === 'tooManyBlocks') {
			throw new ApiError(meta.errors.tooManyBlocks);
		}

		if (contentCheck === 'invalid') {
			throw new ApiError(meta.errors.invalidContent);
		}
	} else {
		content = undefined;
	}

	let eyeCatchingImage = null;
	if (ps.eyeCatchingImageId != null) {
		eyeCatchingImage = await DriveFiles.findOneBy({
			id: ps.eyeCatchingImageId,
			userId: user.id,
		});

		if (eyeCatchingImage == null) {
			throw new ApiError(meta.errors.noSuchFile);
		}
	}

	await Pages.findBy({
		id: Not(ps.pageId),
		userId: user.id,
		name: ps.name,
	}).then(result => {
		if (result.length > 0) {
			throw new ApiError(meta.errors.nameAlreadyExists);
		}
	});

	await Pages.update(page.id, {
		updatedAt: new Date(),
		title: ps.title,
		name: ps.name === undefined ? page.name : ps.name,
		summary: ps.name === undefined ? page.summary : ps.summary,
		content: content === undefined ? page.content : content,
		variables: ps.variables,
		script: ps.script,
		alignCenter: ps.alignCenter === undefined ? page.alignCenter : ps.alignCenter,
		hideTitleWhenPinned: ps.hideTitleWhenPinned === undefined ? page.hideTitleWhenPinned : ps.hideTitleWhenPinned,
		font: ps.font === undefined ? page.font : ps.font,
		eyeCatchingImageId: ps.eyeCatchingImageId === null
			? null
			: ps.eyeCatchingImageId === undefined
				? page.eyeCatchingImageId
				: eyeCatchingImage!.id,
	});
});
