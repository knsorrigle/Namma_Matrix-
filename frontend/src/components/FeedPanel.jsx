import Sprite from './Sprite.jsx'

export default function FeedPanel({ world, onCitizen }) {
  if (!world.feed.length) return <p className="empty">Nobody has posted yet. Change something in God Mode and run a day to get them talking.</p>
  return (
    <ul className="feed">
      {world.feed.map((p, i) => {
        const c = world.citizens[p.citizen_id]
        return (
          <li key={world.feed.length - i}>
            {c && <Sprite citizen={c} scale={2} />}
            <div>
              <button className="link" onClick={() => onCitizen(p.citizen_id)}>{p.name}</button>
              <small> {p.ward}, day {p.tick}</small>
              <p>{p.text}</p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
