import ms from 'ms';
import { Pages, DriveFiles } from '@/models/index.js';
import { genId } from '@/misc/gen-id.js';
import { Page } from '@/models/entities/page.js';
import define from '../../define.js';
import { ApiError } from '../../error.js';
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

	res: {
		type: 'object',
		optional: false, nullable: false,
		ref: 'Page',
	},

	errors: {
		noSuchFile: {
			message: 'No such file.',
			code: 'NO_SUCH_FILE',
			id: 'b7b97489-0f66-4b12-a5ff-b21bd63f6e1c',
		},
		nameAlreadyExists: {
			message: 'Specified name already exists.',
			code: 'NAME_ALREADY_EXISTS',
			id: '4650348e-301c-499a-83c9-6aa988c66bc1',
		},
		tooManyBlocks: {
			message: 'The page has too many blocks or they are nested too deeply.',
			code: 'TOO_MANY_BLOCKS',
			id: '882bec8b-adc7-4e73-898e-ece40be6a00a',
		},
		invalidContent: {
			message: 'The page content is invalid.',
			code: 'INVALID_CONTENT',
			id: 'eb2230d1-2f65-4bdf-9c18-c40b9ede4216',
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		title: { type: 'string' },
		name: { type: 'string', minLength: 1 },
		summary: { type: 'string', nullable: true },
		content: {
			type: 'array',
			maxItems: MAX_PAGE_BLOCKS,
			items: {
				type: 'object',
				additionalProperties: true,
			},
		},
		variables: { type: 'array', items: {
			type: 'object', additionalProperties: true,
		} },
		script: { type: 'string' },
		eyeCatchingImageId: { type: 'string', format: 'misskey:id', nullable: true },
		font: { type: 'string', enum: ['serif', 'sans-serif'], default: 'sans-serif' },
		alignCenter: { type: 'boolean', default: false },
		hideTitleWhenPinned: { type: 'boolean', default: false },
	},
	required: ['title', 'name', 'content', 'variables', 'script'],
} as const;

// eslint-disable-next-line import/no-default-export
export default define(meta, paramDef, async (ps, user) => {
	// Page本文の検証
	const contentCheck = checkPageContent(ps.content);

	if (contentCheck === 'tooManyBlocks') {
		throw new ApiError(meta.errors.tooManyBlocks);
	}

	if (contentCheck === 'invalid') {
		throw new ApiError(meta.errors.invalidContent);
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
		userId: user.id,
		name: ps.name,
	}).then(result => {
		if (result.length > 0) {
			throw new ApiError(meta.errors.nameAlreadyExists);
		}
	});

	const page = await Pages.insert(new Page({
		id: genId(),
		createdAt: new Date(),
		updatedAt: new Date(),
		title: ps.title,
		name: ps.name,
		summary: ps.summary,
		content: ps.content,
		variables: ps.variables,
		script: ps.script,
		eyeCatchingImageId: eyeCatchingImage ? eyeCatchingImage.id : null,
		userId: user.id,
		visibility: 'public',
		alignCenter: ps.alignCenter,
		hideTitleWhenPinned: ps.hideTitleWhenPinned,
		font: ps.font,
	})).then(x => Pages.findOneByOrFail(x.identifiers[0]));

	return await Pages.pack(page);
});
