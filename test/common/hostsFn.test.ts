/**
 * @author: oldj
 * @homepage: https://oldj.net
 */

import { describe, expect, it } from 'vitest'
import type { IHostsListObject } from '../../src/common/data'
import { findItemById, setOnStateOfItem } from '../../src/common/hostsFn'

describe('hostsFn test', () => {
  const makeAList = (): IHostsListObject[] => {
    return [
      { id: '1' },
      {
        id: '2', type: 'folder', folder_mode: 0, children: [
          { id: '2.1' },
          { id: '2.2' },
          { id: '2.3' },
        ],
      },
      {
        id: '3', type: 'folder', folder_mode: 1, children: [
          { id: '3.1' },
          { id: '3.2' },
          { id: '3.3' },
          {
            id: '3.4', type: 'folder', folder_mode: 2, children: [
              { id: '3.4.1' },
              { id: '3.4.2' },
              { id: '3.4.3' },
            ],
          },
        ],
      },
      {
        id: '4', type: 'folder', folder_mode: 2, children: [
          { id: '4.1' },
          { id: '4.2' },
          { id: '4.3' },
          {
            id: '4.4', type: 'folder', folder_mode: 1, children: [
              { id: '4.4.1' },
              { id: '4.4.2' },
              { id: '4.4.3' },
            ],
          },
        ],
      },
      { id: '5' },
      { id: '6' },
    ]
  }

  const getItem = (list: IHostsListObject[], id: string): any => findItemById(list, id) || {}
  const expectItemOn = (list: IHostsListObject[], id: string, value: boolean) => {
    expect(Boolean(getItem(list, id).on)).toBe(value)
  }
  const expectTopLevelOn = (list: IHostsListObject[], expected: boolean[]) => {
    expect(list.slice(0, expected.length).map((item) => Boolean(item.on))).toEqual(expected)
  }

  it('updateOneItem top level test', () => {
    let list: IHostsListObject[] = [
      { id: '1' },
    ]
    list = setOnStateOfItem(list, '1', true, 0)
    expectTopLevelOn(list, [true])

    list = [
      { id: '1' },
      { id: '2' },
    ]
    list = setOnStateOfItem(list, '1', true, 0)
    expectTopLevelOn(list, [true, false])

    list = setOnStateOfItem(list, '2', true, 0)
    expectTopLevelOn(list, [true, true])

    list = [
      { id: '1' },
      { id: '2', on: true },
      { id: '3', on: true },
    ]
    list = setOnStateOfItem(list, '1', true, 1)
    expectTopLevelOn(list, [true, false, false])

    list = [
      { id: '1' },
      { id: '2', on: true },
      { id: '3', on: true },
    ]
    list = setOnStateOfItem(list, '1', true, 2)
    expectTopLevelOn(list, [true, true, true])
  })

  it('updateOneItem folder test', () => {
    let list = makeAList()
    list = setOnStateOfItem(list, '1', true, 1)
    expectTopLevelOn(list, [true, false, false, false])

    list = setOnStateOfItem(list, '2', true, 1)
    expectTopLevelOn(list, [false, true, false, false])

    list = setOnStateOfItem(list, '2.1', true, 0)
    expectItemOn(list, '2.1', true)
    expectItemOn(list, '2.2', false)
    expectItemOn(list, '2.3', false)

    list = setOnStateOfItem(list, '2.2', true, 0)
    expectItemOn(list, '2.1', true)
    expectItemOn(list, '2.2', true)
    expectItemOn(list, '2.3', false)

    list = setOnStateOfItem(list, '2.3', true, 1)
    expectItemOn(list, '2.1', false)
    expectItemOn(list, '2.2', false)
    expectItemOn(list, '2.3', true)

    list = setOnStateOfItem(list, '2.1', true, 1)
    expectItemOn(list, '2.1', true)
    expectItemOn(list, '2.2', false)
    expectItemOn(list, '2.3', false)

    list = setOnStateOfItem(list, '2.2', true, 2)
    expectItemOn(list, '2.1', true)
    expectItemOn(list, '2.2', true)
    expectItemOn(list, '2.3', false)

    list = setOnStateOfItem(list, '3.1', true, 0)
    expectItemOn(list, '3.1', true)
    expectItemOn(list, '3.2', false)
    expectItemOn(list, '3.3', false)

    list = setOnStateOfItem(list, '3.2', true, 0)
    expectItemOn(list, '3.1', false)
    expectItemOn(list, '3.2', true)
    expectItemOn(list, '3.3', false)

    list = setOnStateOfItem(list, '3.3', true, 1)
    expectItemOn(list, '3.1', false)
    expectItemOn(list, '3.2', false)
    expectItemOn(list, '3.3', true)

    list = setOnStateOfItem(list, '3.1', true, 2)
    expectItemOn(list, '3.1', true)
    expectItemOn(list, '3.2', false)
    expectItemOn(list, '3.3', false)
    expectItemOn(list, '3.4', false)

    list = setOnStateOfItem(list, '3.4.1', true, 0)
    expectItemOn(list, '3.4.1', true)
    expectItemOn(list, '3.4.2', false)
    expectItemOn(list, '3.4.3', false)

    list = setOnStateOfItem(list, '3.4.2', true, 0)
    expectItemOn(list, '3.4.1', true)
    expectItemOn(list, '3.4.2', true)
    expectItemOn(list, '3.4.3', false)

    list = setOnStateOfItem(list, '3.4.3', true, 1)
    expectItemOn(list, '3.4.1', true)
    expectItemOn(list, '3.4.2', true)
    expectItemOn(list, '3.4.3', true)

    list = setOnStateOfItem(list, '3.4.3', false, 2)
    expectItemOn(list, '3.4.1', true)
    expectItemOn(list, '3.4.2', true)
    expectItemOn(list, '3.4.3', false)

    list = setOnStateOfItem(list, '4.1', true, 0)
    expectItemOn(list, '4.1', true)
    expectItemOn(list, '4.2', false)
    expectItemOn(list, '4.3', false)

    list = setOnStateOfItem(list, '4.2', true, 1)
    expectItemOn(list, '4.1', true)
    expectItemOn(list, '4.2', true)
    expectItemOn(list, '4.3', false)

    list = setOnStateOfItem(list, '4.3', true, 2)
    expectItemOn(list, '4.1', true)
    expectItemOn(list, '4.2', true)
    expectItemOn(list, '4.3', true)

    list = setOnStateOfItem(list, '4.4.1', true, 0)
    expectItemOn(list, '4.4.1', true)
    expectItemOn(list, '4.4.2', false)
    expectItemOn(list, '4.4.3', false)

    list = setOnStateOfItem(list, '4.4.2', true, 1)
    expectItemOn(list, '4.4.1', false)
    expectItemOn(list, '4.4.2', true)
    expectItemOn(list, '4.4.3', false)

    list = setOnStateOfItem(list, '4.4.3', true, 2)
    expectItemOn(list, '4.4.1', false)
    expectItemOn(list, '4.4.2', false)
    expectItemOn(list, '4.4.3', true)

    list = setOnStateOfItem(list, '4.4.3', false, 2)
    expectItemOn(list, '4.4.1', false)
    expectItemOn(list, '4.4.2', false)
    expectItemOn(list, '4.4.3', false)
  })

  it('inherits global single-choice mode when folder_mode is 0 or omitted with switch-all enabled', () => {
    // Turning on a folder whose mode inherits global single-choice must not enable all children.
    let list: IHostsListObject[] = [
      {
        id: 'f',
        type: 'folder',
        folder_mode: 0,
        on: false,
        children: [
          { id: 'c1', on: false },
          { id: 'c2', on: false },
        ],
      },
    ]
    list = setOnStateOfItem(list, 'f', true, 1, true)
    expectItemOn(list, 'f', true)
    expectItemOn(list, 'c1', false)
    expectItemOn(list, 'c2', false)

    // Turning on a sibling inside an inheriting single-choice folder must not flip the parent on.
    list = [
      {
        id: 'f',
        type: 'folder',
        on: false,
        children: [
          { id: 'c1', on: true },
          { id: 'c2', on: false },
        ],
      },
    ]
    list = setOnStateOfItem(list, 'c2', true, 1, true)
    expectItemOn(list, 'f', false)
    expectItemOn(list, 'c1', false)
    expectItemOn(list, 'c2', true)

    // Turning off the active child inside an inheriting single-choice folder must not flip the parent off.
    list = [
      {
        id: 'f',
        type: 'folder',
        folder_mode: 0,
        on: true,
        children: [
          { id: 'c1', on: true },
          { id: 'c2', on: false },
        ],
      },
    ]
    list = setOnStateOfItem(list, 'c1', false, 1, true)
    expectItemOn(list, 'f', true)
    expectItemOn(list, 'c1', false)
    expectItemOn(list, 'c2', false)

    // Explicit multi-choice folder (folder_mode: 2) still cascades even when global mode is single-choice.
    list = [
      {
        id: 'f',
        type: 'folder',
        folder_mode: 2,
        on: false,
        children: [
          { id: 'c1', on: false },
          { id: 'c2', on: false },
        ],
      },
    ]
    list = setOnStateOfItem(list, 'f', true, 1, true)
    expectItemOn(list, 'f', true)
    expectItemOn(list, 'c1', true)
    expectItemOn(list, 'c2', true)

    // Switching a nested inheriting single-choice folder off/on via an ancestor must not cascade into it.
    list = [
      {
        id: 'outer',
        type: 'folder',
        folder_mode: 2,
        on: false,
        children: [
          {
            id: 'inner',
            type: 'folder',
            folder_mode: 0,
            on: false,
            children: [
              { id: 'c1', on: false },
              { id: 'c2', on: false },
            ],
          },
        ],
      },
    ]
    list = setOnStateOfItem(list, 'outer', true, 1, true)
    expectItemOn(list, 'outer', true)
    expectItemOn(list, 'inner', true)
    expectItemOn(list, 'c1', false)
    expectItemOn(list, 'c2', false)
  })
})
